package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	digestManualCooldown     = 60 * time.Second
	digestCooldownMaxEntries = 10_000
	digestMaxWorkspaces      = 100
	digestBaselineLookback   = 12
	digestTickTimeout        = 60 * time.Second
	digestWorkspaceTimeout   = 10 * time.Second
	digestDispatchTimeout    = 10 * time.Second
)

// DigestOptions configures the optional weekly architecture drift digest scheduler and deep links.
type DigestOptions struct {
	Enabled          bool
	DayOfWeek        time.Weekday
	HourUTC          int
	PublicBaseURL    string
	Workspaces       []string
	SkipIfNoChanges  bool
	MaxAutoSnapshots int
}

// SetDigestOptions applies digest scheduler configuration. In playground mode, Enabled is always forced false.
func (s *Server) SetDigestOptions(opts DigestOptions) {
	if s.playground {
		opts.Enabled = false
	}
	if opts.MaxAutoSnapshots <= 0 {
		opts.MaxAutoSnapshots = 8
	} else if opts.MaxAutoSnapshots < 2 {
		opts.MaxAutoSnapshots = 2
	} else if opts.MaxAutoSnapshots > 12 {
		opts.MaxAutoSnapshots = 12
	}
	if opts.HourUTC < 0 {
		opts.HourUTC = 0
	} else if opts.HourUTC > 23 {
		opts.HourUTC = 23
	}
	if normalized, err := domain.ValidatePublicBaseURL(opts.PublicBaseURL); err == nil {
		opts.PublicBaseURL = normalized
	} else {
		opts.PublicBaseURL = ""
	}
	s.digestOpts = opts
}

func (s *Server) handleGetDriftFeed(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	wsID := store.WorkspaceFromContext(ctx)

	limit := 20
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			if n < 1 {
				limit = 1
			} else if n > 20 {
				limit = 20
			} else {
				limit = n
			}
		}
	}

	snaps, err := s.repo.ListRecentTopologySnapshots(ctx, limit+1)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	liveTopo, err := s.repo.GetTopology(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	now := time.Now().UTC()
	entries := []domain.ChangeFeedEntry{}
	latestSnapshotID := ""

	if len(snaps) > 0 {
		latestSnapshotID = snaps[0].ID
		liveEntry := domain.BuildChangeFeedEntry(
			"live:"+snaps[0].ID,
			"live_drift",
			wsID,
			now,
			domain.TopologyDiffRef{ID: snaps[0].ID, Label: snaps[0].Label},
			domain.TopologyDiffRef{ID: "live", Label: "Live"},
			snaps[0].Topology,
			liveTopo,
		)
		entries = append(entries, liveEntry)
	}

	for i := 0; i+1 < len(snaps) && len(entries) < limit; i++ {
		newer := snaps[i]
		older := snaps[i+1]
		kind := "release_snapshot"
		if strings.HasPrefix(newer.ID, domain.AutoDigestSnapshotPrefix) {
			kind = "weekly_digest"
		}
		entry := domain.BuildChangeFeedEntry(
			"snap:"+older.ID+"->"+newer.ID,
			kind,
			wsID,
			newer.CreatedAt,
			domain.TopologyDiffRef{ID: older.ID, Label: older.Label},
			domain.TopologyDiffRef{ID: newer.ID, Label: newer.Label},
			older.Topology,
			newer.Topology,
		)
		entries = append(entries, entry)
	}

	if len(entries) > limit {
		entries = entries[:limit]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"workspaceId":      wsID,
		"latestSnapshotId": latestSnapshotID,
		"entries":          entries,
	})
}

func (s *Server) handleGetDigestPreview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	wsID := store.WorkspaceFromContext(ctx)
	wsName := s.lookupWorkspaceName(ctx, wsID)

	webhookCount := 0
	if !s.playground && s.notifier != nil {
		webhookCount = s.notifier.MatchingCount("topology.drift", wsID)
	}

	fromID := strings.TrimSpace(r.URL.Query().Get("from"))
	toID := strings.TrimSpace(r.URL.Query().Get("to"))
	if toID == "" {
		toID = "live"
	}

	if fromID == "" {
		snaps, err := s.repo.ListRecentTopologySnapshots(ctx, digestBaselineLookback)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if len(snaps) == 0 {
			writeJSON(w, http.StatusOK, domain.ArchitectureDigest{
				WorkspaceID:      wsID,
				WorkspaceName:    wsName,
				GeneratedAt:      time.Now().UTC(),
				HasBaseline:      false,
				Heuristics:       domain.HeuristicDeltaSummary{AddedByKind: map[domain.HeuristicKind]int{}, ResolvedByKind: map[domain.HeuristicKind]int{}},
				NewFindings:      []domain.HeuristicFinding{},
				ResolvedFindings: []domain.HeuristicFinding{},
				Title:            "Architecture Digest — " + wsName,
				Summary:          "Save a baseline snapshot or enable weekly digest to compare topology drift.",
				WebhookCount:     webhookCount,
			})
			return
		}
		baseline := pickBaselineSnapshot(snaps)
		fromID = baseline.ID
	}

	fromRef, baseTopo, status, err := s.resolveDigestRef(ctx, fromID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	toRef, targetTopo, status, err := s.resolveDigestRef(ctx, toID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}

	digest := domain.BuildArchitectureDigest(
		wsID,
		wsName,
		s.digestOpts.PublicBaseURL,
		time.Now().UTC(),
		fromRef,
		toRef,
		baseTopo,
		targetTopo,
	)
	digest.WebhookCount = webhookCount
	writeJSON(w, http.StatusOK, digest)
}

func (s *Server) handleSendDriftDigest(w http.ResponseWriter, r *http.Request) {
	if s.playground {
		writeError(w, http.StatusForbidden, "write operations are disabled in read-only playground mode")
		return
	}

	ctx := r.Context()
	wsID := store.WorkspaceFromContext(ctx)

	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body exceeds maximum allowed size")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		From         string `json:"from"`
		To           string `json:"to"`
		SaveBaseline bool   `json:"saveBaseline"`
	}
	if len(strings.TrimSpace(string(body))) > 0 {
		if err := json.Unmarshal(body, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid json payload")
			return
		}
	}

	webhookCount := 0
	if s.notifier != nil {
		webhookCount = s.notifier.MatchingCount("topology.drift", wsID)
	}
	if webhookCount == 0 {
		writeError(w, http.StatusBadRequest, "no webhook configured for topology.drift in this workspace")
		return
	}

	now := time.Now().UTC()
	retryAfter, inFlight := s.acquireManualDigestSlot(wsID, now)
	if inFlight {
		writeError(w, http.StatusConflict, "digest delivery is already in progress for this workspace")
		return
	}
	if retryAfter > 0 {
		secs := int(math.Ceil(retryAfter.Seconds()))
		if secs < 1 {
			secs = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, "digest send cooldown active; retry later")
		return
	}
	defer s.releaseManualDigestSlot(wsID)

	fromID := strings.TrimSpace(req.From)
	toID := strings.TrimSpace(req.To)
	if toID == "" {
		toID = "live"
	}

	if fromID == "" {
		snaps, err := s.repo.ListRecentTopologySnapshots(ctx, digestBaselineLookback)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if len(snaps) == 0 {
			writeError(w, http.StatusBadRequest, "no baseline snapshot available for this workspace")
			return
		}
		fromID = pickBaselineSnapshot(snaps).ID
	}

	fromRef, baseTopo, status, err := s.resolveDigestRef(ctx, fromID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	toRef, targetTopo, status, err := s.resolveDigestRef(ctx, toID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}

	wsName := s.lookupWorkspaceName(ctx, wsID)
	digest := domain.BuildArchitectureDigest(
		wsID,
		wsName,
		s.digestOpts.PublicBaseURL,
		now,
		fromRef,
		toRef,
		baseTopo,
		targetTopo,
	)

	s.stampManualDigestSent(wsID, now)

	if req.SaveBaseline && digest.HasChanges && toID == "live" {
		autoSnap, err := newAutoDigestSnapshot(now, targetTopo)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to generate snapshot id")
			return
		}
		if err := s.repo.SaveTopologySnapshot(ctx, autoSnap); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		toRef = domain.TopologyDiffRef{ID: autoSnap.ID, Label: autoSnap.Label}
		digest = domain.BuildArchitectureDigest(
			wsID,
			wsName,
			s.digestOpts.PublicBaseURL,
			now,
			fromRef,
			toRef,
			baseTopo,
			targetTopo,
		)
		_, _ = s.repo.PruneAutoDigestSnapshots(ctx, domain.AutoDigestSnapshotPrefix, s.digestOpts.MaxAutoSnapshots)
	}

	runHex, err := generateRandomHex(4)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate digest run id")
		return
	}
	runID := "run-manual-" + now.Format("20060102150405") + "-" + runHex
	_, _ = s.repo.ClaimDigestRun(ctx, domain.DriftDigestRun{
		ID:             runID,
		WorkspaceID:    wsID,
		TriggerType:    "manual",
		ScheduleWindow: nil,
		FromSnapshotID: fromRef.ID,
		ToSnapshotID:   toRef.ID,
		HasChanges:     digest.HasChanges,
		SummaryText:    digest.Summary,
		CreatedAt:      now,
	})

	p, _ := ctx.Value(principalContextKey{}).(auth.Principal)
	sendCtx, cancel := context.WithTimeout(ctx, digestDispatchTimeout)
	defer cancel()
	dispatchErr := s.notifier.Dispatch(sendCtx, notify.Event{
		Type:        "topology.drift",
		WorkspaceID: wsID,
		Title:       digest.Title,
		Summary:     digest.Summary,
		Actor:       digestOutboundActor(p),
		Link:        digest.DiffURL,
		Timestamp:   now,
	})

	if dispatchErr != nil {
		errSummary := redactDigestError(dispatchErr)
		_ = s.repo.CompleteDigestRun(ctx, runID, "failed", fromRef.ID, toRef.ID, digest.HasChanges, digest.Summary, errSummary)
		s.recordAudit(r, "drift.digest.send", wsID, http.StatusBadGateway)
		writeError(w, http.StatusBadGateway, errSummary)
		return
	}

	_ = s.repo.CompleteDigestRun(ctx, runID, "sent", fromRef.ID, toRef.ID, digest.HasChanges, digest.Summary, "")
	s.recordAudit(r, "drift.digest.send", wsID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "sent",
		"workspaceId":  wsID,
		"hasChanges":   digest.HasChanges,
		"webhookCount": webhookCount,
		"from":         digest.From,
		"to":           digest.To,
		"summary":      digest.Summary,
	})
}

// RunScheduledDigestTick evaluates whether the weekly digest window is open and dispatches at most one run
// per workspace per ISO week (enforced by a database partial unique index).
func (s *Server) RunScheduledDigestTick(ctx context.Context, now time.Time) {
	if s.playground || !s.digestOpts.Enabled {
		return
	}
	if !s.digestRunning.CompareAndSwap(false, true) {
		return
	}
	defer s.digestRunning.Store(false)

	utcNow := now.UTC()
	if utcNow.Weekday() != s.digestOpts.DayOfWeek || utcNow.Hour() < s.digestOpts.HourUTC {
		return
	}

	tickCtx, cancel := context.WithTimeout(ctx, digestTickTimeout)
	defer cancel()

	isoYear, isoWeek := utcNow.ISOWeek()
	window := fmt.Sprintf("%04d-W%02d", isoYear, isoWeek)

	workspaces, err := s.repo.ListWorkspaces(tickCtx)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("scheduled drift digest: failed to list workspaces", "error", err)
		}
		return
	}
	if len(workspaces) > digestMaxWorkspaces {
		workspaces = workspaces[:digestMaxWorkspaces]
	}

	for _, ws := range workspaces {
		if tickCtx.Err() != nil {
			return
		}
		if !matchesDigestWorkspace(s.digestOpts.Workspaces, ws.ID) {
			continue
		}
		s.runScheduledDigestForWorkspace(tickCtx, ws, window, utcNow)
	}
}

func (s *Server) runScheduledDigestForWorkspace(parentCtx context.Context, ws domain.Workspace, window string, now time.Time) {
	wsCtx, cancel := context.WithTimeout(store.WithWorkspace(parentCtx, ws.ID), digestWorkspaceTimeout)
	defer cancel()

	liveTopo, err := s.repo.GetTopology(wsCtx)
	if err != nil {
		return
	}
	if len(liveTopo.Services) == 0 && len(liveTopo.Containers) == 0 {
		return
	}

	snaps, err := s.repo.ListRecentTopologySnapshots(wsCtx, digestBaselineLookback)
	if err != nil {
		return
	}

	winCopy := window
	schedHex, err := generateRandomHex(3)
	if err != nil {
		return
	}
	runID := "run-sched-" + window + "-" + now.Format("20060102150405") + "-" + schedHex
	claimed, err := s.repo.ClaimDigestRun(wsCtx, domain.DriftDigestRun{
		ID:             runID,
		WorkspaceID:    ws.ID,
		TriggerType:    "scheduled",
		ScheduleWindow: &winCopy,
		CreatedAt:      now,
	})
	if err != nil || !claimed {
		return
	}

	// Quiet first-run bootstrap: create baseline snapshot without sending a webhook.
	if len(snaps) == 0 {
		autoSnap, err := newAutoDigestSnapshot(now, liveTopo)
		if err != nil {
			_ = s.repo.CompleteDigestRun(wsCtx, runID, "failed", "", "", false, "", redactDigestError(err))
			return
		}
		if err := s.repo.SaveTopologySnapshot(wsCtx, autoSnap); err != nil {
			_ = s.repo.CompleteDigestRun(wsCtx, runID, "failed", "", "", false, "", redactDigestError(err))
			return
		}
		_, _ = s.repo.PruneAutoDigestSnapshots(wsCtx, domain.AutoDigestSnapshotPrefix, s.digestOpts.MaxAutoSnapshots)
		_ = s.repo.CompleteDigestRun(wsCtx, runID, "bootstrapped", "", autoSnap.ID, false, "Initial weekly baseline saved.", "")
		return
	}

	baseline := pickBaselineSnapshot(snaps)
	fromRef := domain.TopologyDiffRef{ID: baseline.ID, Label: baseline.Label}
	toRef := domain.TopologyDiffRef{ID: "live", Label: "Live"}

	digest := domain.BuildArchitectureDigest(
		ws.ID,
		ws.Name,
		s.digestOpts.PublicBaseURL,
		now,
		fromRef,
		toRef,
		baseline.Topology,
		liveTopo,
	)

	if !digest.HasChanges && s.digestOpts.SkipIfNoChanges {
		_ = s.repo.CompleteDigestRun(wsCtx, runID, "skipped_empty", fromRef.ID, toRef.ID, false, digest.Summary, "")
		return
	}

	if digest.HasChanges {
		autoSnap, err := newAutoDigestSnapshot(now, liveTopo)
		if err != nil {
			_ = s.repo.CompleteDigestRun(wsCtx, runID, "failed", fromRef.ID, "", true, digest.Summary, redactDigestError(err))
			return
		}
		if err := s.repo.SaveTopologySnapshot(wsCtx, autoSnap); err != nil {
			_ = s.repo.CompleteDigestRun(wsCtx, runID, "failed", fromRef.ID, "", true, digest.Summary, redactDigestError(err))
			return
		}
		toRef = domain.TopologyDiffRef{ID: autoSnap.ID, Label: autoSnap.Label}
		digest = domain.BuildArchitectureDigest(
			ws.ID,
			ws.Name,
			s.digestOpts.PublicBaseURL,
			now,
			fromRef,
			toRef,
			baseline.Topology,
			liveTopo,
		)
		_, _ = s.repo.PruneAutoDigestSnapshots(wsCtx, domain.AutoDigestSnapshotPrefix, s.digestOpts.MaxAutoSnapshots)
	}

	if s.notifier == nil || s.notifier.MatchingCount("topology.drift", ws.ID) == 0 {
		_ = s.repo.CompleteDigestRun(wsCtx, runID, "skipped_empty", fromRef.ID, toRef.ID, digest.HasChanges, digest.Summary, "no matching webhook configured")
		return
	}

	dispatchErr := s.notifier.Dispatch(wsCtx, notify.Event{
		Type:        "topology.drift",
		WorkspaceID: ws.ID,
		Title:       digest.Title,
		Summary:     digest.Summary,
		Actor:       "weekly-digest",
		Link:        digest.DiffURL,
		Timestamp:   now,
	})
	if dispatchErr != nil {
		errSummary := redactDigestError(dispatchErr)
		_ = s.repo.CompleteDigestRun(wsCtx, runID, "failed", fromRef.ID, toRef.ID, digest.HasChanges, digest.Summary, errSummary)
		if s.logger != nil {
			s.logger.Warn("scheduled drift digest dispatch failed", "workspace", ws.ID, "window", window, "error", errSummary)
		}
		return
	}
	_ = s.repo.CompleteDigestRun(wsCtx, runID, "sent", fromRef.ID, toRef.ID, digest.HasChanges, digest.Summary, "")
}

func (s *Server) resolveDigestRef(ctx context.Context, ref string) (domain.TopologyDiffRef, domain.Topology, int, error) {
	if ref == "live" {
		topo, err := s.repo.GetTopology(ctx)
		if err != nil {
			return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusInternalServerError, err
		}
		return domain.TopologyDiffRef{ID: "live", Label: "Live"}, topo, http.StatusOK, nil
	}
	snap, err := s.repo.GetTopologySnapshot(ctx, ref)
	if errors.Is(err, store.ErrNotFound) {
		return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusNotFound, errors.New("snapshot not found")
	}
	if err != nil {
		return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusInternalServerError, err
	}
	return domain.TopologyDiffRef{ID: snap.ID, Label: snap.Label}, snap.Topology, http.StatusOK, nil
}

func (s *Server) lookupWorkspaceName(ctx context.Context, wsID string) string {
	list, err := s.repo.ListWorkspaces(ctx)
	if err != nil {
		return wsID
	}
	for _, ws := range list {
		if ws.ID == wsID && strings.TrimSpace(ws.Name) != "" {
			return ws.Name
		}
	}
	return wsID
}

func pickBaselineSnapshot(snaps []domain.TopologySnapshot) domain.TopologySnapshot {
	for _, snap := range snaps {
		if strings.HasPrefix(snap.ID, domain.AutoDigestSnapshotPrefix) {
			return snap
		}
	}
	return snaps[0]
}

func newAutoDigestSnapshot(now time.Time, topo domain.Topology) (domain.TopologySnapshot, error) {
	utc := now.UTC()
	suffix, err := generateRandomHex(3)
	if err != nil {
		return domain.TopologySnapshot{}, fmt.Errorf("generate snapshot id: %w", err)
	}
	id := domain.AutoDigestSnapshotPrefix + utc.Format("20060102-150405") + "-" + suffix
	label := fmt.Sprintf("Weekly baseline (%s)", utc.Format("2006-01-02"))
	return domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta(id, label, utc, topo),
		Topology:             topo,
	}, nil
}

func digestOutboundActor(p auth.Principal) string {
	if dn := strings.TrimSpace(p.DisplayName); dn != "" && !strings.Contains(dn, "@") {
		return dn
	}
	if sub := strings.TrimSpace(p.Subject); sub != "" && !strings.Contains(sub, "@") {
		return sub
	}
	return "manual-admin"
}

func matchesDigestWorkspace(allowed []string, workspaceID string) bool {
	if len(allowed) == 0 {
		return true
	}
	target := strings.TrimSpace(workspaceID)
	for _, a := range allowed {
		if strings.EqualFold(strings.TrimSpace(a), target) {
			return true
		}
	}
	return false
}

func (s *Server) acquireManualDigestSlot(wsID string, now time.Time) (retryAfter time.Duration, inFlight bool) {
	s.digestCooldownMu.Lock()
	defer s.digestCooldownMu.Unlock()

	if s.digestInFlight == nil {
		s.digestInFlight = make(map[string]bool)
	}
	if s.digestLastManual == nil {
		s.digestLastManual = make(map[string]time.Time)
	}
	if s.digestInFlight[wsID] {
		return 0, true
	}
	if last, ok := s.digestLastManual[wsID]; ok {
		if elapsed := now.Sub(last); elapsed < digestManualCooldown {
			return digestManualCooldown - elapsed, false
		}
	}
	s.digestInFlight[wsID] = true
	return 0, false
}

func (s *Server) stampManualDigestSent(wsID string, now time.Time) {
	s.digestCooldownMu.Lock()
	defer s.digestCooldownMu.Unlock()

	if s.digestLastManual == nil {
		s.digestLastManual = make(map[string]time.Time)
	}
	if _, exists := s.digestLastManual[wsID]; !exists && len(s.digestLastManual) >= digestCooldownMaxEntries {
		for k, ts := range s.digestLastManual {
			if now.Sub(ts) >= digestManualCooldown {
				delete(s.digestLastManual, k)
			}
		}
		if len(s.digestLastManual) >= digestCooldownMaxEntries {
			var oldestKey string
			var oldestTime time.Time
			first := true
			for k, ts := range s.digestLastManual {
				if first || ts.Before(oldestTime) {
					oldestKey = k
					oldestTime = ts
					first = false
				}
			}
			if !first {
				delete(s.digestLastManual, oldestKey)
			}
		}
	}
	s.digestLastManual[wsID] = now
}

func (s *Server) releaseManualDigestSlot(wsID string) {
	s.digestCooldownMu.Lock()
	defer s.digestCooldownMu.Unlock()
	delete(s.digestInFlight, wsID)
}

func redactDigestError(err error) string {
	if err == nil {
		return ""
	}
	msg := strings.TrimSpace(err.Error())
	runes := []rune(msg)
	if len(runes) > 240 {
		return string(runes[:237]) + "..."
	}
	return msg
}
