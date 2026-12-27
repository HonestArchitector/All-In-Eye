package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	defaultConnectProbeTimeout = 3 * time.Second
	maxConnectProbeTimeout     = 5 * time.Second
	defaultMaxTargetsPerWS     = 25
	maxConnectBodyBytes        = 32 << 10 // 32 KiB
	maxSampleResources         = 12
)

// ConnectOptions configures the manual + Connect HTTP API and SSRF guard policy.
type ConnectOptions struct {
	Enabled                bool
	Policy                 netguard.Policy
	ProbeTimeout           time.Duration
	MaxTargetsPerWorkspace int
	SecretBox              *netguard.SecretBox
}

func defaultConnectOptions() ConnectOptions {
	box, _ := netguard.NewSecretBox("", true)
	return ConnectOptions{
		Enabled:                true,
		Policy:                 netguard.Policy{AllowPrivateNetworks: false},
		ProbeTimeout:           defaultConnectProbeTimeout,
		MaxTargetsPerWorkspace: defaultMaxTargetsPerWS,
		SecretBox:              box,
	}
}

// SetConnectOptions updates the runtime policy and encryption helper for + Connect routes.
func (s *Server) SetConnectOptions(opts ConnectOptions) {
	if opts.ProbeTimeout <= 0 {
		opts.ProbeTimeout = defaultConnectProbeTimeout
	}
	if opts.ProbeTimeout > maxConnectProbeTimeout {
		opts.ProbeTimeout = maxConnectProbeTimeout
	}
	if opts.MaxTargetsPerWorkspace <= 0 {
		opts.MaxTargetsPerWorkspace = defaultMaxTargetsPerWS
	}
	if opts.SecretBox == nil {
		opts.SecretBox, _ = netguard.NewSecretBox("", true)
	}
	s.connect = opts
}

// ConnectEnabled reports whether the + Connect feature is active.
func (s *Server) ConnectEnabled() bool {
	return s.connect.Enabled
}

func (s *Server) registerConnectRoutes() {
	s.mux.HandleFunc("GET /api/connect/targets", s.withRole(auth.RoleAdmin, s.handleListConnectTargets))
	s.mux.HandleFunc("POST /api/connect/probe", s.withRole(auth.RoleAdmin, s.handleConnectProbe))
	s.mux.HandleFunc("POST /api/connect/targets", s.withRole(auth.RoleAdmin, s.handleAttachConnectTarget))
	s.mux.HandleFunc("POST /api/connect/targets/{id}/sync", s.withRole(auth.RoleAdmin, s.handleSyncConnectTarget))
	s.mux.HandleFunc("DELETE /api/connect/targets/{id}", s.withRole(auth.RoleAdmin, s.handleDeleteConnectTarget))
}

type connectRequest struct {
	Name            string   `json:"name"`
	Kind            string   `json:"kind"`
	Host            string   `json:"host"`
	Port            int      `json:"port"`
	Database        string   `json:"database"`
	Username        string   `json:"username"`
	Password        string   `json:"password"`
	SSLMode         string   `json:"sslMode"`
	ManagementURL   string   `json:"managementUrl"`
	VHost           string   `json:"vhost"`
	Brokers         []string `json:"brokers"`
	ExcludeInternal *bool    `json:"excludeInternal"`
	Schemas         []string `json:"schemas"`
	TLS             bool     `json:"tls"`
}

type connectProbeResponse struct {
	Ok                  bool     `json:"ok"`
	LatencyMs           int64    `json:"latencyMs"`
	Kind                string   `json:"kind"`
	Name                string   `json:"name"`
	Endpoint            string   `json:"endpoint"`
	DiscoveredResources int      `json:"discoveredResources"`
	SampleResources     []string `json:"sampleResources"`
	Error               string   `json:"error,omitempty"`
	BlockedBySSRF       bool     `json:"blockedBySSRF,omitempty"`
}

func (s *Server) handleListConnectTargets(w http.ResponseWriter, r *http.Request) {
	targets, err := s.repo.ListScrapeTargets(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for i := range targets {
		targets[i].SecretEnc = ""
		targets[i].LastError = scrubConnectError(targets[i].LastError, "")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":              s.connect.Enabled,
		"allowPrivateNetworks": s.connect.Policy.AllowPrivateNetworks,
		"allowedCidrsCount":    len(s.connect.Policy.AllowedCIDRs),
		"targets":              targets,
	})
}

func (s *Server) handleConnectProbe(w http.ResponseWriter, r *http.Request) {
	if !s.connect.Enabled {
		writeError(w, http.StatusForbidden, "manual connect feature is disabled by server policy")
		return
	}
	body, err := readLimitedBodyN(w, r, maxConnectBodyBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req connectRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	spec, err := normalizeConnectRequest(req)
	if err != nil {
		if errors.Is(err, netguard.ErrSSRFBlocked) {
			s.recordAudit(r, "connect.probe", sanitizeAuditTarget(req.Kind, req.Host, req.ManagementURL, req.Brokers), http.StatusOK)
			writeJSON(w, http.StatusOK, connectProbeResponse{
				Ok:              false,
				Kind:            strings.ToLower(strings.TrimSpace(req.Kind)),
				Name:            strings.TrimSpace(req.Name),
				SampleResources: []string{},
				Error:           scrubConnectError(err.Error(), req.Password),
				BlockedBySSRF:   true,
			})
			return
		}
		writeError(w, http.StatusBadRequest, scrubConnectError(err.Error(), req.Password))
		return
	}

	scraper, err := s.buildGuardedScraper(spec.Name, spec.Kind, spec.Config, req.Password, s.connect.ProbeTimeout)
	if err != nil {
		blocked := errors.Is(err, netguard.ErrSSRFBlocked)
		if blocked {
			s.recordAudit(r, "connect.probe", spec.Kind+":"+spec.Endpoint, http.StatusOK)
			writeJSON(w, http.StatusOK, connectProbeResponse{
				Ok:              false,
				Kind:            spec.Kind,
				Name:            spec.Name,
				Endpoint:        spec.Endpoint,
				SampleResources: []string{},
				Error:           scrubConnectError(err.Error(), req.Password),
				BlockedBySSRF:   true,
			})
			return
		}
		writeError(w, http.StatusBadRequest, scrubConnectError(err.Error(), req.Password))
		return
	}

	probeCtx, cancel := context.WithTimeout(r.Context(), s.connect.ProbeTimeout)
	defer cancel()
	start := time.Now()
	batch, scrapeErr := scraper.Scrape(probeCtx)
	latencyMs := time.Since(start).Milliseconds()

	s.recordAudit(r, "connect.probe", spec.Kind+":"+spec.Endpoint, http.StatusOK)

	if scrapeErr != nil {
		blocked := errors.Is(scrapeErr, netguard.ErrSSRFBlocked)
		writeJSON(w, http.StatusOK, connectProbeResponse{
			Ok:              false,
			LatencyMs:       latencyMs,
			Kind:            spec.Kind,
			Name:            spec.Name,
			Endpoint:        spec.Endpoint,
			SampleResources: []string{},
			Error:           scrubConnectError(scrapeErr.Error(), req.Password),
			BlockedBySSRF:   blocked,
		})
		return
	}

	samples := make([]string, 0, min(len(batch.Resources), maxSampleResources))
	for _, res := range batch.Resources {
		if len(samples) >= maxSampleResources {
			break
		}
		samples = append(samples, res.Name)
	}
	writeJSON(w, http.StatusOK, connectProbeResponse{
		Ok:                  true,
		LatencyMs:           latencyMs,
		Kind:                spec.Kind,
		Name:                spec.Name,
		Endpoint:            spec.Endpoint,
		DiscoveredResources: len(batch.Resources),
		SampleResources:     samples,
	})
}

func (s *Server) handleAttachConnectTarget(w http.ResponseWriter, r *http.Request) {
	if !s.connect.Enabled {
		writeError(w, http.StatusForbidden, "manual connect feature is disabled by server policy")
		return
	}
	body, err := readLimitedBodyN(w, r, maxConnectBodyBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req connectRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	existing, err := s.repo.ListScrapeTargets(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if len(existing) >= s.connect.MaxTargetsPerWorkspace {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("maximum connected targets per workspace reached (%d)", s.connect.MaxTargetsPerWorkspace))
		return
	}

	spec, err := normalizeConnectRequest(req)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, netguard.ErrSSRFBlocked) {
			status = http.StatusForbidden
			s.recordAudit(r, "connect.attach.blocked", sanitizeAuditTarget(req.Kind, req.Host, req.ManagementURL, req.Brokers), status)
		}
		writeError(w, status, scrubConnectError(err.Error(), req.Password))
		return
	}

	if err := s.validateConnectTargetPolicy(r.Context(), spec.Kind, spec.Config); err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, netguard.ErrSSRFBlocked) {
			status = http.StatusForbidden
			s.recordAudit(r, "connect.attach.blocked", sanitizeAuditTarget(req.Kind, req.Host, req.ManagementURL, req.Brokers), status)
		}
		writeError(w, status, scrubConnectError(err.Error(), req.Password))
		return
	}

	wsID := store.WorkspaceFromContext(r.Context())
	targetHex, err := generateRandomHex(8)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate target id")
		return
	}
	targetID := "conn-" + targetHex
	aad := connectSecretAAD(wsID, targetID, spec.Kind)
	secretEnc, err := s.connect.SecretBox.SealWithAAD(req.Password, aad)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to seal target credentials")
		return
	}

	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	now := time.Now().UTC()
	target := domain.ScrapeTarget{
		ID:          targetID,
		WorkspaceID: wsID,
		Name:        spec.Name,
		Kind:        spec.Kind,
		Endpoint:    spec.Endpoint,
		Config:      spec.Config,
		HasSecret:   secretEnc != "",
		SecretEnc:   secretEnc,
		CreatedBy:   p.Subject,
		CreatedAt:   now,
	}

	s.connectMu.Lock()
	existing, err = s.repo.ListScrapeTargets(r.Context())
	if err != nil {
		s.connectMu.Unlock()
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if len(existing) >= s.connect.MaxTargetsPerWorkspace {
		s.connectMu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("maximum connected targets per workspace reached (%d)", s.connect.MaxTargetsPerWorkspace))
		return
	}
	if err := s.repo.SaveScrapeTarget(r.Context(), target); err != nil {
		s.connectMu.Unlock()
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.connectMu.Unlock()

	var probeError string
	scraper, buildErr := s.buildGuardedScraper(target.Name, target.Kind, target.Config, req.Password, s.connect.ProbeTimeout)
	if buildErr != nil {
		probeError = scrubConnectError(buildErr.Error(), req.Password)
		target.LastRunAt = &now
		target.LastError = probeError
		_ = s.repo.UpdateScrapeTargetStatus(r.Context(), target.ID, target.LastRunAt, nil, probeError, 0)
	} else {
		syncCtx, cancel := context.WithTimeout(r.Context(), s.connect.ProbeTimeout)
		batch, scrapeErr := scraper.Scrape(syncCtx)
		cancel()
		target.LastRunAt = &now
		if scrapeErr != nil {
			probeError = scrubConnectError(scrapeErr.Error(), req.Password)
			target.LastError = probeError
			_ = s.repo.UpdateScrapeTargetStatus(r.Context(), target.ID, target.LastRunAt, nil, probeError, 0)
		} else {
			if applyErr := s.repo.ApplyBatch(r.Context(), batch); applyErr != nil {
				probeError = scrubConnectError(applyErr.Error(), req.Password)
				target.LastError = probeError
				_ = s.repo.UpdateScrapeTargetStatus(r.Context(), target.ID, target.LastRunAt, nil, probeError, 0)
			} else {
				target.LastSuccessAt = &now
				target.LastError = ""
				target.DiscoveredResources = len(batch.Resources)
				_ = s.repo.UpdateScrapeTargetStatus(r.Context(), target.ID, target.LastRunAt, target.LastSuccessAt, "", target.DiscoveredResources)
			}
		}
	}

	s.recordAudit(r, "connect.attach", target.ID, http.StatusCreated)

	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	target.SecretEnc = ""
	writeJSON(w, http.StatusCreated, map[string]any{
		"target":     target,
		"topology":   topo,
		"probeError": probeError,
	})
}

func (s *Server) handleSyncConnectTarget(w http.ResponseWriter, r *http.Request) {
	if !s.connect.Enabled {
		writeError(w, http.StatusForbidden, "manual connect feature is disabled by server policy")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing target id")
		return
	}
	target, err := s.repo.GetScrapeTarget(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "connected target not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	updated, err := s.syncSingleConnectTarget(r.Context(), target)
	if err != nil {
		writeError(w, http.StatusInternalServerError, scrubConnectError(err.Error(), ""))
		return
	}
	s.recordAudit(r, "connect.sync", target.ID, http.StatusOK)

	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	updated.SecretEnc = ""
	writeJSON(w, http.StatusOK, map[string]any{
		"target":   updated,
		"topology": topo,
	})
}

func (s *Server) handleDeleteConnectTarget(w http.ResponseWriter, r *http.Request) {
	if !s.connect.Enabled {
		writeError(w, http.StatusForbidden, "manual connect feature is disabled by server policy")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing target id")
		return
	}
	if err := s.repo.DeleteScrapeTarget(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connected target not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "connect.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// SyncAllConnectTargets syncs every persisted scrape target across all workspaces.
// Intended for the HA leader background loop.
func (s *Server) SyncAllConnectTargets(ctx context.Context) {
	if !s.connect.Enabled {
		return
	}
	targets, err := s.repo.ListAllScrapeTargets(ctx)
	if err != nil {
		if s.logger != nil {
			s.logger.Error("list connect targets failed", "error", err)
		}
		return
	}
	for _, target := range targets {
		wsCtx := store.WithWorkspace(ctx, target.WorkspaceID)
		_, syncErr := s.syncSingleConnectTarget(wsCtx, target)
		if syncErr != nil && s.logger != nil {
			s.logger.Warn("connect target sync failed", "workspace", target.WorkspaceID, "target", target.ID, "error", scrubConnectError(syncErr.Error(), ""))
		}
	}
}

func (s *Server) syncSingleConnectTarget(ctx context.Context, target domain.ScrapeTarget) (domain.ScrapeTarget, error) {
	now := time.Now().UTC()
	wsID := target.WorkspaceID
	if wsID == "" {
		wsID = store.WorkspaceFromContext(ctx)
	}
	password, err := s.connect.SecretBox.OpenWithAAD(target.SecretEnc, connectSecretAAD(wsID, target.ID, target.Kind))
	if err != nil {
		cleanErr := "failed to decrypt target credentials"
		target.LastRunAt = &now
		target.LastError = cleanErr
		_ = s.repo.UpdateScrapeTargetStatus(ctx, target.ID, target.LastRunAt, target.LastSuccessAt, cleanErr, target.DiscoveredResources)
		return target, nil
	}

	scraper, err := s.buildGuardedScraper(target.Name, target.Kind, target.Config, password, s.connect.ProbeTimeout)
	if err != nil {
		cleanErr := scrubConnectError(err.Error(), password)
		target.LastRunAt = &now
		target.LastError = cleanErr
		_ = s.repo.UpdateScrapeTargetStatus(ctx, target.ID, target.LastRunAt, target.LastSuccessAt, cleanErr, target.DiscoveredResources)
		return target, nil
	}

	scrapeCtx, cancel := context.WithTimeout(ctx, s.connect.ProbeTimeout)
	batch, scrapeErr := scraper.Scrape(scrapeCtx)
	cancel()

	target.LastRunAt = &now
	if scrapeErr != nil {
		cleanErr := scrubConnectError(scrapeErr.Error(), password)
		target.LastError = cleanErr
		_ = s.repo.UpdateScrapeTargetStatus(ctx, target.ID, target.LastRunAt, target.LastSuccessAt, cleanErr, target.DiscoveredResources)
		return target, nil
	}
	if err := s.repo.ApplyBatch(ctx, batch); err != nil {
		cleanErr := scrubConnectError(err.Error(), password)
		target.LastError = cleanErr
		_ = s.repo.UpdateScrapeTargetStatus(ctx, target.ID, target.LastRunAt, target.LastSuccessAt, cleanErr, target.DiscoveredResources)
		return target, errors.New(cleanErr)
	}

	target.LastSuccessAt = &now
	target.LastError = ""
	target.DiscoveredResources = len(batch.Resources)
	_ = s.repo.UpdateScrapeTargetStatus(ctx, target.ID, target.LastRunAt, target.LastSuccessAt, "", target.DiscoveredResources)
	return target, nil
}

func (s *Server) connectStatusesForWorkspace(ctx context.Context) []ingest.ScrapeTargetStatus {
	targets, err := s.repo.ListScrapeTargets(ctx)
	if err != nil {
		return nil
	}
	isAdmin := true
	if s.auth != nil && s.auth.Enabled() {
		p, ok := ctx.Value(principalContextKey{}).(auth.Principal)
		isAdmin = ok && p.Role.Allows(auth.RoleAdmin)
	}
	out := make([]ingest.ScrapeTargetStatus, 0, len(targets))
	for _, t := range targets {
		lastErr := ""
		if t.LastError != "" {
			if isAdmin {
				lastErr = scrubConnectError(t.LastError, "")
			} else {
				lastErr = "sync error (admin view required for details)"
			}
		}
		st := ingest.ScrapeTargetStatus{
			Name:                t.Name,
			Kind:                t.Kind,
			LastError:           lastErr,
			DiscoveredResources: t.DiscoveredResources,
		}
		if t.LastRunAt != nil {
			st.LastRun = *t.LastRunAt
		}
		if t.LastSuccessAt != nil {
			st.LastSuccess = *t.LastSuccessAt
		}
		out = append(out, st)
	}
	return out
}

func (s *Server) runConnectTargetsForWorkspace(ctx context.Context) []ingest.ScrapeTargetStatus {
	if !s.connect.Enabled {
		return nil
	}
	targets, err := s.repo.ListScrapeTargets(ctx)
	if err != nil {
		return nil
	}
	out := make([]ingest.ScrapeTargetStatus, 0, len(targets))
	for _, t := range targets {
		updated, _ := s.syncSingleConnectTarget(ctx, t)
		st := ingest.ScrapeTargetStatus{
			Name:                updated.Name,
			Kind:                updated.Kind,
			LastError:           scrubConnectError(updated.LastError, ""),
			DiscoveredResources: updated.DiscoveredResources,
		}
		if updated.LastRunAt != nil {
			st.LastRun = *updated.LastRunAt
		}
		if updated.LastSuccessAt != nil {
			st.LastSuccess = *updated.LastSuccessAt
		}
		out = append(out, st)
	}
	return out
}

var connectSchemaIdentRe = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_$]*$`)

func connectSecretAAD(workspaceID, targetID, kind string) string {
	return workspaceID + "\x00" + targetID + "\x00" + kind
}

type normalizedConnectSpec struct {
	Name     string
	Kind     string
	Endpoint string
	Config   domain.ScrapeTargetConfig
}

func normalizeConnectRequest(req connectRequest) (normalizedConnectSpec, error) {
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	name := strings.TrimSpace(req.Name)

	switch kind {
	case "postgres":
		host := stripIPv6Brackets(strings.TrimSpace(req.Host))
		if host == "" {
			return normalizedConnectSpec{}, errors.New("postgres host is required")
		}
		if err := rejectDisallowedHostPrefix(host); err != nil {
			return normalizedConnectSpec{}, err
		}
		port := req.Port
		if port == 0 {
			port = 5432
		}
		if port < 1 || port > 65535 {
			return normalizedConnectSpec{}, errors.New("port must be between 1 and 65535")
		}
		db := strings.TrimSpace(req.Database)
		if db == "" {
			return normalizedConnectSpec{}, errors.New("postgres database is required")
		}
		if strings.ContainsAny(db, "\x00\r\n") {
			return normalizedConnectSpec{}, errors.New("postgres database contains disallowed control characters")
		}
		user := strings.TrimSpace(req.Username)
		if user == "" {
			return normalizedConnectSpec{}, errors.New("postgres username is required")
		}
		if strings.ContainsAny(user, "\x00\r\n") {
			return normalizedConnectSpec{}, errors.New("postgres username contains disallowed control characters")
		}
		sslMode := strings.ToLower(strings.TrimSpace(req.SSLMode))
		if sslMode == "" {
			sslMode = "prefer"
		}
		switch sslMode {
		case "disable", "prefer", "require", "verify-ca", "verify-full":
		default:
			return normalizedConnectSpec{}, fmt.Errorf("unsupported postgres sslMode %q", sslMode)
		}
		schemas := cleanStringSlice(req.Schemas)
		if len(schemas) == 0 {
			schemas = []string{"public"}
		}
		for _, sc := range schemas {
			if strings.ContainsAny(sc, "\x00\r\n") || !connectSchemaIdentRe.MatchString(sc) {
				return normalizedConnectSpec{}, fmt.Errorf("invalid postgres schema identifier %q", sc)
			}
		}
		if name == "" {
			name = "PostgreSQL · " + db
		}
		return normalizedConnectSpec{
			Name:     name,
			Kind:     kind,
			Endpoint: net.JoinHostPort(host, strconv.Itoa(port)) + "/" + db,
			Config: domain.ScrapeTargetConfig{
				Host:     host,
				Port:     port,
				Database: db,
				Username: user,
				SSLMode:  sslMode,
				Schemas:  schemas,
			},
		}, nil

	case "kafka":
		brokers := cleanStringSlice(req.Brokers)
		if len(brokers) == 0 && strings.TrimSpace(req.Host) != "" {
			port := req.Port
			if port == 0 {
				port = 9092
			}
			brokers = []string{net.JoinHostPort(stripIPv6Brackets(strings.TrimSpace(req.Host)), strconv.Itoa(port))}
		}
		if len(brokers) == 0 {
			return normalizedConnectSpec{}, errors.New("at least one kafka broker host:port is required")
		}
		normalizedBrokers := make([]string, 0, len(brokers))
		for _, b := range brokers {
			if err := rejectDisallowedHostPrefix(b); err != nil {
				return normalizedConnectSpec{}, err
			}
			host, portStr, err := net.SplitHostPort(b)
			if err != nil {
				host = stripIPv6Brackets(b)
				portStr = "9092"
			}
			host = stripIPv6Brackets(strings.TrimSpace(host))
			if host == "" {
				return normalizedConnectSpec{}, errors.New("kafka broker host cannot be empty")
			}
			if err := rejectDisallowedHostPrefix(host); err != nil {
				return normalizedConnectSpec{}, err
			}
			port, err := strconv.Atoi(portStr)
			if err != nil || port < 1 || port > 65535 {
				return normalizedConnectSpec{}, fmt.Errorf("invalid kafka broker port %q", portStr)
			}
			normalizedBrokers = append(normalizedBrokers, net.JoinHostPort(host, strconv.Itoa(port)))
		}
		exclude := true
		if req.ExcludeInternal != nil {
			exclude = *req.ExcludeInternal
		}
		if name == "" {
			name = "Kafka · " + normalizedBrokers[0]
		}
		return normalizedConnectSpec{
			Name:     name,
			Kind:     kind,
			Endpoint: strings.Join(normalizedBrokers, ","),
			Config: domain.ScrapeTargetConfig{
				Brokers:         normalizedBrokers,
				ExcludeInternal: &exclude,
			},
		}, nil

	case "rabbitmq":
		rawURL := strings.TrimSpace(req.ManagementURL)
		if rawURL == "" && strings.TrimSpace(req.Host) != "" {
			port := req.Port
			if port == 0 {
				port = 15672
			}
			scheme := "http"
			if req.TLS {
				scheme = "https"
			}
			rawURL = scheme + "://" + net.JoinHostPort(strings.TrimSpace(req.Host), strconv.Itoa(port))
		}
		if rawURL == "" {
			return normalizedConnectSpec{}, errors.New("rabbitmq managementUrl is required")
		}
		parsed, err := netguard.ValidateTargetURL(rawURL, "http", "https")
		if err != nil {
			return normalizedConnectSpec{}, err
		}
		if parsed.User != nil {
			return normalizedConnectSpec{}, errors.New("do not embed credentials inside managementUrl; use username and password fields")
		}
		cleanedPath := ""
		if parsed.Path != "" && parsed.Path != "/" {
			cleanedPath = path.Clean(parsed.Path)
			if !strings.HasPrefix(cleanedPath, "/") {
				cleanedPath = "/" + cleanedPath
			}
			if cleanedPath == "/" {
				cleanedPath = ""
			}
		}
		cleanURL := strings.TrimRight(parsed.Scheme+"://"+parsed.Host+cleanedPath, "/")
		endpoint := parsed.Host
		vhost := strings.TrimSpace(req.VHost)
		if vhost == "." || vhost == ".." {
			return normalizedConnectSpec{}, fmt.Errorf("invalid rabbitmq vhost %q", vhost)
		}
		if name == "" {
			name = "RabbitMQ · " + endpoint
		}
		return normalizedConnectSpec{
			Name:     name,
			Kind:     kind,
			Endpoint: endpoint,
			Config: domain.ScrapeTargetConfig{
				ManagementURL: cleanURL,
				Username:      strings.TrimSpace(req.Username),
				VHost:         vhost,
				TLS:           strings.EqualFold(parsed.Scheme, "https"),
			},
		}, nil

	case "redis":
		host := stripIPv6Brackets(strings.TrimSpace(req.Host))
		if host == "" {
			return normalizedConnectSpec{}, errors.New("redis host is required")
		}
		if err := rejectDisallowedHostPrefix(host); err != nil {
			return normalizedConnectSpec{}, err
		}
		port := req.Port
		if port == 0 {
			port = 6379
		}
		if port < 1 || port > 65535 {
			return normalizedConnectSpec{}, errors.New("port must be between 1 and 65535")
		}
		if name == "" {
			name = "Redis · " + host
		}
		return normalizedConnectSpec{
			Name:     name,
			Kind:     kind,
			Endpoint: net.JoinHostPort(host, strconv.Itoa(port)),
			Config: domain.ScrapeTargetConfig{
				Host:     host,
				Port:     port,
				Username: strings.TrimSpace(req.Username),
				TLS:      req.TLS,
			},
		}, nil

	default:
		return normalizedConnectSpec{}, fmt.Errorf("unsupported target kind %q (valid: postgres, kafka, rabbitmq, redis)", req.Kind)
	}
}

func (s *Server) validateConnectTargetPolicy(parentCtx context.Context, kind string, cfg domain.ScrapeTargetConfig) error {
	ctx, cancel := context.WithTimeout(parentCtx, 2*time.Second)
	defer cancel()

	checkHost := func(host string) error {
		if err := rejectDisallowedHostPrefix(host); err != nil {
			return err
		}
		if ip, err := netip.ParseAddr(strings.TrimSpace(host)); err == nil {
			if ip.Zone() != "" {
				return &netguard.BlockedError{Target: host, Reason: "IPv6 zone-qualified literals are not allowed"}
			}
			return s.connect.Policy.CheckIP(ip)
		}
		resolved, err := net.DefaultResolver.LookupIPAddr(ctx, strings.TrimSpace(host))
		if err != nil {
			// Allow saving if DNS is temporarily unavailable; SafeDialer will enforce policy on every dial.
			return nil
		}
		for _, r := range resolved {
			ip, ok := netip.AddrFromSlice(r.IP)
			if !ok {
				return &netguard.BlockedError{Target: host, Reason: "resolved to invalid IP"}
			}
			if err := s.connect.Policy.CheckIP(ip); err != nil {
				return err
			}
		}
		return nil
	}

	switch kind {
	case "postgres", "redis":
		return checkHost(cfg.Host)
	case "kafka":
		for _, b := range cfg.Brokers {
			host, _, err := net.SplitHostPort(b)
			if err != nil {
				return err
			}
			if err := checkHost(host); err != nil {
				return err
			}
		}
		return nil
	case "rabbitmq":
		u, err := netguard.ValidateTargetURL(cfg.ManagementURL, "http", "https")
		if err != nil {
			return err
		}
		return checkHost(u.Hostname())
	default:
		return fmt.Errorf("unsupported kind %q", kind)
	}
}

func (s *Server) buildGuardedScraper(name, kind string, cfg domain.ScrapeTargetConfig, password string, timeout time.Duration) (ingest.Scraper, error) {
	if timeout <= 0 {
		timeout = defaultConnectProbeTimeout
	}
	safeDialer := &netguard.SafeDialer{
		Policy: s.connect.Policy,
		Dialer: &net.Dialer{Timeout: timeout},
	}

	switch kind {
	case "postgres":
		return &ingest.PostgresScraper{
			TargetName:  name,
			Host:        cfg.Host,
			Port:        cfg.Port,
			Database:    cfg.Database,
			User:        cfg.Username,
			Password:    password,
			SSLMode:     cfg.SSLMode,
			Schemas:     cfg.Schemas,
			DialContext: safeDialer.DialContext,
		}, nil
	case "kafka":
		exclude := true
		if cfg.ExcludeInternal != nil {
			exclude = *cfg.ExcludeInternal
		}
		return &ingest.KafkaScraper{
			TargetName:      name,
			Brokers:         cfg.Brokers,
			ExcludeInternal: exclude,
			UseTLS:          cfg.TLS,
			SASLMechanism:   cfg.SASLMechanism,
			SASLUsername:    cfg.Username,
			SASLPassword:    password,
			DialContext:     safeDialer.DialContext,
		}, nil
	case "rabbitmq":
		if _, err := netguard.ValidateTargetURL(cfg.ManagementURL, "http", "https"); err != nil {
			return nil, err
		}
		httpClient := netguard.NewHTTPClient(s.connect.Policy, netguard.HTTPClientOptions{
			Timeout:             timeout,
			TLSHandshakeTimeout: timeout,
			MaxRedirects:        0,
			AllowedSchemes:      []string{"http", "https"},
		})
		return &ingest.RabbitMQScraper{
			TargetName:    name,
			ManagementURL: cfg.ManagementURL,
			Username:      cfg.Username,
			Password:      password,
			VHost:         cfg.VHost,
			Client:        httpClient,
		}, nil
	case "redis":
		return &ingest.RedisScraper{
			TargetName:  name,
			Host:        cfg.Host,
			Port:        cfg.Port,
			Username:    cfg.Username,
			Password:    password,
			UseTLS:      cfg.TLS,
			DialContext: safeDialer.DialContext,
		}, nil
	default:
		return nil, fmt.Errorf("unsupported target kind %q", kind)
	}
}

func rejectDisallowedHostPrefix(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if u, err := url.Parse(trimmed); err == nil && u.Scheme != "" {
		switch strings.ToLower(u.Scheme) {
		case "unix", "file", "gopher", "ftp":
			return &netguard.BlockedError{
				Target: u.Scheme + "://",
				Reason: fmt.Sprintf("scheme %q is not allowed", u.Scheme),
			}
		}
	}
	if strings.HasPrefix(trimmed, "/") || strings.Contains(strings.ToLower(trimmed), "unix://") {
		return &netguard.BlockedError{
			Target: trimmed,
			Reason: "unix socket paths are not allowed",
		}
	}
	return nil
}

func scrubConnectError(raw, password string) string {
	if raw == "" {
		return ""
	}
	out := raw
	if password != "" {
		out = strings.ReplaceAll(out, password, "<redacted>")
		if q := url.QueryEscape(password); q != "" && q != password {
			out = strings.ReplaceAll(out, q, "<redacted>")
		}
		if p := url.PathEscape(password); p != "" && p != password {
			out = strings.ReplaceAll(out, p, "<redacted>")
		}
	}
	out = ingest.ScrubPII(out)
	return out
}

func sanitizeAuditTarget(kind, host, mgmtURL string, brokers []string) string {
	cleanKind := stripControlChars(strings.ToLower(strings.TrimSpace(kind)))
	if mgmtURL != "" {
		if u, err := url.Parse(mgmtURL); err == nil && u.Host != "" {
			return cleanKind + ":" + stripControlChars(u.Host)
		}
	}
	candidate := strings.TrimSpace(host)
	if candidate == "" && len(brokers) > 0 {
		candidate = strings.TrimSpace(brokers[0])
	}
	// Strip any embedded user:pass@ prefix before recording in audit logs.
	if at := strings.LastIndex(candidate, "@"); at >= 0 && at+1 < len(candidate) {
		candidate = candidate[at+1:]
	}
	return cleanKind + ":" + stripControlChars(candidate)
}

func stripControlChars(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func stripIPv6Brackets(host string) string {
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") && len(host) >= 2 {
		inner := host[1 : len(host)-1]
		if ip, err := netip.ParseAddr(inner); err == nil && ip.Is6() {
			return inner
		}
	}
	return host
}

func cleanStringSlice(in []string) []string {
	var out []string
	for _, item := range in {
		if s := strings.TrimSpace(item); s != "" {
			out = append(out, s)
		}
	}
	return out
}
