package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const maxCommentTextRunes = 4096

// SetNotifier attaches a webhook dispatcher for drift and board collaboration alerts.
func (s *Server) SetNotifier(n *notify.Dispatcher) {
	s.notifier = n
}

// --- User Flows ---

func (s *Server) handleListUserFlows(w http.ResponseWriter, r *http.Request) {
	flows, err := s.repo.ListUserFlows(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"flows": flows})
}

func (s *Server) handleSaveUserFlow(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing flow id")
		return
	}
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var flow domain.UserFlow
	if err := json.Unmarshal(body, &flow); err != nil {
		writeError(w, http.StatusBadRequest, "invalid flow json: "+err.Error())
		return
	}
	flow.ID = id
	if strings.TrimSpace(flow.Name) == "" {
		flow.Name = "User Flow"
	}
	flow.UpdatedAt = time.Now().UTC()
	if err := s.repo.SaveUserFlow(r.Context(), flow); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "flow.save", id, http.StatusOK)
	writeJSON(w, http.StatusOK, flow)
}

func (s *Server) handleDeleteUserFlow(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if err := s.repo.DeleteUserFlow(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "flow not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "flow.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// --- Board Collaboration: Approval Status, Comments & Version History ---

func (s *Server) handleUpdateDraftStatus(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	draft, err := s.repo.GetDraft(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "draft not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Status  string `json:"status"`
		Summary string `json:"summary"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid status json")
		return
	}
	prevStatus := draft.Status
	if prevStatus == "" {
		prevStatus = domain.BoardStatusDraft
	}
	draft.Status = domain.NormalizeBoardStatus(req.Status)
	draft.UpdatedAt = time.Now().UTC()

	if err := s.repo.SaveDraft(r.Context(), draft); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	summary := strings.TrimSpace(req.Summary)
	if summary == "" {
		summary = "Status changed: " + string(prevStatus) + " -> " + string(draft.Status)
	}
	_, _ = s.repo.SaveDraftVersion(r.Context(), domain.DraftVersion{
		DraftID:  id,
		Author:   p.Subject,
		Summary:  summary,
		Status:   draft.Status,
		Snapshot: draft,
	})
	s.recordAudit(r, "draft.status", id+":"+string(draft.Status), http.StatusOK)
	s.notifier.DispatchAsync(notify.Event{
		Type:        "draft.status_changed",
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Title:       "Board Status Updated: " + draft.Name,
		Summary:     summary,
		Actor:       p.Subject,
	})
	writeJSON(w, http.StatusOK, draft)
}

func (s *Server) handleAddDraftComment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	draft, err := s.repo.GetDraft(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "draft not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		TargetID string `json:"targetId"`
		Text     string `json:"text"`
		Author   string `json:"author"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid comment json")
		return
	}
	text := strings.TrimSpace(req.Text)
	if text == "" {
		writeError(w, http.StatusBadRequest, "comment text is required")
		return
	}
	if utf8.RuneCountInString(text) > maxCommentTextRunes {
		writeError(w, http.StatusBadRequest, "comment text exceeds maximum length of 4096 characters")
		return
	}
	targetID := strings.TrimSpace(req.TargetID)
	if targetID == "" {
		targetID = "board"
	}
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	var author string
	if s.auth.Enabled() {
		author = p.Subject
		if author == "" {
			author = p.Email
		}
		if author == "" {
			author = "architect"
		}
	} else {
		author = strings.TrimSpace(req.Author)
		if author == "" {
			author = p.Subject
		}
		if author == "" {
			author = "architect"
		}
	}

	comment := domain.BoardComment{
		ID:        "cmt_" + generateRandomHex(6),
		TargetID:  targetID,
		Author:    author,
		Text:      text,
		Resolved:  false,
		CreatedAt: time.Now().UTC(),
	}
	draft.Comments = append(draft.Comments, comment)
	draft.UpdatedAt = time.Now().UTC()
	if err := s.repo.SaveDraft(r.Context(), draft); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "draft.comment", id+":"+comment.ID, http.StatusCreated)
	s.notifier.DispatchAsync(notify.Event{
		Type:        "draft.commented",
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Title:       "New Comment on " + draft.Name,
		Summary:     author + " on `" + targetID + "`: " + text,
		Actor:       author,
	})
	writeJSON(w, http.StatusCreated, map[string]any{
		"comment": comment,
		"draft":   draft,
	})
}

func (s *Server) handleResolveDraftComment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	commentID := strings.TrimSpace(r.PathValue("commentId"))
	draft, err := s.repo.GetDraft(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "draft not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	body, _ := readLimitedBody(w, r)
	var req struct {
		Resolved *bool `json:"resolved"`
	}
	_ = json.Unmarshal(body, &req)

	found := false
	for i := range draft.Comments {
		if draft.Comments[i].ID == commentID {
			if req.Resolved != nil {
				draft.Comments[i].Resolved = *req.Resolved
			} else {
				draft.Comments[i].Resolved = !draft.Comments[i].Resolved
			}
			found = true
			break
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, "comment not found")
		return
	}
	draft.UpdatedAt = time.Now().UTC()
	if err := s.repo.SaveDraft(r.Context(), draft); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, draft)
}

func (s *Server) handleListDraftVersions(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	versions, err := s.repo.ListDraftVersions(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": versions})
}

func (s *Server) handleRestoreDraftVersion(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	verID := strings.TrimSpace(r.PathValue("versionId"))
	ver, err := s.repo.GetDraftVersion(r.Context(), id, verID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "version not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	restored := ver.Snapshot
	restored.ID = id
	restored.ShareToken = ""
	restored.IsShared = false
	restored.UpdatedAt = time.Now().UTC()
	if err := s.repo.SaveDraft(r.Context(), restored); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	_, _ = s.repo.SaveDraftVersion(r.Context(), domain.DraftVersion{
		DraftID:  id,
		Author:   p.Subject,
		Summary:  "Restored from v" + verID,
		Status:   restored.Status,
		Snapshot: restored,
	})
	s.recordAudit(r, "draft.restore_version", id+":"+verID, http.StatusOK)
	writeJSON(w, http.StatusOK, restored)
}

func (s *Server) handleTestNotifications(w http.ResponseWriter, r *http.Request) {
	if s.notifier == nil || s.notifier.Count() == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"sent": 0, "status": "no webhooks configured"})
		return
	}
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	err := s.notifier.Dispatch(r.Context(), notify.Event{
		Type:        "topology.drift",
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Title:       "Test Notification",
		Summary:     "All In Eye webhook delivery check succeeded.",
		Actor:       p.Subject,
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sent": s.notifier.Count(), "status": "ok"})
}
