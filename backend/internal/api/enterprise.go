package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func (s *Server) SetAuthenticator(a *auth.Authenticator) {
	if a != nil {
		a.SetTokenVerifier(s.verifyDBToken)
		a.SetSessionVerifier(s.verifySessionToken)
		if a.LocalAuthEnabled() {
			s.localAuthEnabled = true
		}
	}
	s.auth = a
}

// AuthorizeOTLPGRPC validates an incoming OTLP/gRPC request using the same RBAC & workspace rules as HTTP /v1/traces.
func (s *Server) AuthorizeOTLPGRPC(r *http.Request) (string, int, error) {
	p, err := s.auth.Authenticate(r)
	if err != nil {
		return "", 16, errors.New("authentication required") // UNAUTHENTICATED
	}
	if !p.Role.Allows(auth.RoleEditor) {
		return "", 7, errors.New("insufficient role: requires editor") // PERMISSION_DENIED
	}
	wsID := extractWorkspaceID(r)
	if !p.AllowsWorkspace(wsID) {
		return "", 7, errors.New("access denied for workspace: " + wsID) // PERMISSION_DENIED
	}
	return wsID, 0, nil
}

// withRole enforces optional RBAC + workspace scoping and attaches the active workspace & principal to r.Context().
func (s *Server) withRole(required auth.Role, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := s.auth.Authenticate(r)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if p.AuthMethod == "session" && isMutatingMethod(r.Method) {
			if err := s.checkCSRF(r); err != nil {
				writeError(w, http.StatusForbidden, err.Error())
				return
			}
		}
		if !p.Role.Allows(required) {
			writeError(w, http.StatusForbidden, "insufficient role: requires "+string(required))
			return
		}
		wsID := extractWorkspaceID(r)
		if !p.AllowsWorkspace(wsID) {
			writeError(w, http.StatusForbidden, "access denied for workspace: "+wsID)
			return
		}
		ctx := store.WithWorkspace(r.Context(), wsID)
		ctx = context.WithValue(ctx, principalContextKey{}, p)
		next(w, r.WithContext(ctx))
	}
}

func extractWorkspaceID(r *http.Request) string {
	if ws := strings.TrimSpace(r.Header.Get("X-Atlas-Workspace")); ws != "" {
		return ws
	}
	if ws := strings.TrimSpace(r.URL.Query().Get("workspace")); ws != "" {
		return ws
	}
	return domain.DefaultWorkspaceID
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	localActive := s.isLocalAuthActive()
	needsSetup := s.needsSetup(r.Context())

	p, err := s.auth.Authenticate(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error":            "authentication required",
			"authEnabled":      s.auth.Enabled(),
			"localAuthEnabled": localActive,
			"needsSetup":       needsSetup,
			"authenticated":    false,
			"playground":       s.playground,
		})
		return
	}
	resp := map[string]any{
		"authEnabled":      s.auth.Enabled(),
		"localAuthEnabled": localActive,
		"needsSetup":       needsSetup,
		"authenticated":    true,
		"playground":       s.playground,
		"subject":          p.Subject,
		"displayName":      p.DisplayName,
		"email":            p.Email,
		"role":             p.Role,
		"workspaces":       p.Workspaces,
		"authMethod":       p.AuthMethod,
	}
	if p.AuthMethod == "session" && p.Email != "" {
		if user, lookupErr := s.repo.GetUserByEmail(r.Context(), p.Email); lookupErr == nil {
			resp["user"] = user
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListWorkspaces(w http.ResponseWriter, r *http.Request) {
	p, err := s.auth.Authenticate(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	all, err := s.repo.ListWorkspaces(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	visible := make([]domain.Workspace, 0, len(all))
	for _, ws := range all {
		if p.AllowsWorkspace(ws.ID) {
			visible = append(visible, ws)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"workspaces": visible})
}

func (s *Server) handleCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid workspace json: "+err.Error())
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "workspace name is required")
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		id = strings.TrimPrefix(ingest.SlugifyID("ws", name), "ws:")
	}
	ws := domain.Workspace{
		ID:          id,
		Name:        name,
		Description: strings.TrimSpace(req.Description),
		CreatedAt:   time.Now().UTC(),
	}
	if err := s.repo.CreateWorkspace(r.Context(), ws); err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "workspace already exists: "+id)
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(r, "workspace.create", id, http.StatusCreated)
	writeJSON(w, http.StatusCreated, ws)
}

func (s *Server) handleDeleteWorkspace(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing workspace id")
		return
	}
	if id == domain.DefaultWorkspaceID {
		writeError(w, http.StatusBadRequest, "cannot delete default workspace")
		return
	}
	if err := s.repo.DeleteWorkspace(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "workspace.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleShareDraft(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	if _, err := s.repo.GetDraft(r.Context(), draftID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "draft not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var expiresAt *time.Time
	if r.Body != nil {
		if raw, readErr := readLimitedBody(w, r); readErr == nil && len(strings.TrimSpace(string(raw))) > 0 {
			var req struct {
				TTLHours  int    `json:"ttlHours"`
				ExpiresAt string `json:"expiresAt"`
			}
			if err := json.Unmarshal(raw, &req); err != nil {
				writeError(w, http.StatusBadRequest, "invalid share options json")
				return
			}
			if req.TTLHours > 0 {
				t := time.Now().UTC().Add(time.Duration(req.TTLHours) * time.Hour)
				expiresAt = &t
			} else if strings.TrimSpace(req.ExpiresAt) != "" {
				t, parseErr := time.Parse(time.RFC3339, strings.TrimSpace(req.ExpiresAt))
				if parseErr != nil {
					writeError(w, http.StatusBadRequest, "expiresAt must be RFC3339 timestamp")
					return
				}
				utc := t.UTC()
				expiresAt = &utc
			}
		}
	}

	token, err := generateShareToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate share token")
		return
	}
	updated, err := s.repo.SetDraftShare(r.Context(), draftID, token, expiresAt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "draft.share", draftID, http.StatusOK)
	resp := map[string]any{
		"shareToken": token,
		"shareUrl":   "/?share=" + token,
		"draft":      updated,
	}
	if updated.ShareExpiresAt != nil {
		resp["expiresAt"] = updated.ShareExpiresAt
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRevokeDraftShare(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	updated, err := s.repo.SetDraftShare(r.Context(), draftID, "", nil)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "draft not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "draft.revoke_share", draftID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "revoked",
		"draft":  updated,
	})
}

// handleGetSharedDraft serves a public read-only view of a shared DraftOverlay and its workspace topology.
func (s *Server) handleGetSharedDraft(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(r.PathValue("token"))
	if token == "" {
		writeError(w, http.StatusBadRequest, "missing share token")
		return
	}
	view, err := s.repo.GetSharedDraft(r.Context(), token)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "shared plan not found or link revoked")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleIngestKubernetes(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBodyN(w, r, 2<<20)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	batch, err := ingest.ParseKubernetesYAML(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, topo)
}

func generateShareToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
