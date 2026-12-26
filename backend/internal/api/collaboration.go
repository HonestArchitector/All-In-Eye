package api

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	maxCommentTextRunes    = 4096
	maxCommentTargetBytes  = 256
	maxCommentsPerDraft    = 500
	maxCommentCoordAbsVal  = 100_000
)

// SetNotifier attaches a webhook dispatcher for drift and board collaboration alerts.
// It is a no-op in read-only playground mode.
func (s *Server) SetNotifier(n *notify.Dispatcher) {
	if s.playground {
		return
	}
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
		Status   string `json:"status"`
		Summary  string `json:"summary"`
		Revision int    `json:"revision"`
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
	if req.Revision > 0 {
		draft.Revision = req.Revision
	}
	draft.UpdatedAt = time.Now().UTC()

	saved, err := s.repo.SaveDraftChecked(r.Context(), draft)
	if errors.Is(err, store.ErrRevisionConflict) {
		latest, _ := s.repo.GetDraft(r.Context(), id)
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":           "draft was modified by another user",
			"code":            "revision_conflict",
			"currentRevision": latest.Revision,
			"draft":           latest,
		})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	summary := strings.TrimSpace(req.Summary)
	if summary == "" {
		summary = "Status changed: " + string(prevStatus) + " -> " + string(saved.Status)
	}
	_, _ = s.repo.SaveDraftVersion(r.Context(), domain.DraftVersion{
		DraftID:  id,
		Author:   p.Subject,
		Summary:  summary,
		Status:   saved.Status,
		Snapshot: saved,
	})
	s.recordAudit(r, "draft.status", id+":"+string(saved.Status), http.StatusOK)
	s.notifier.DispatchAsync(notify.Event{
		Type:        "draft.status_changed",
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Title:       "Board Status Updated: " + saved.Name,
		Summary:     summary,
		Actor:       p.Subject,
	})
	writeJSON(w, http.StatusOK, saved)
}

func validateCommentPin(x, y *float64) error {
	if (x == nil) != (y == nil) {
		return errors.New("both x and y coordinates must be provided together")
	}
	if x == nil {
		return nil
	}
	if math.IsNaN(*x) || math.IsInf(*x, 0) || math.IsNaN(*y) || math.IsInf(*y, 0) {
		return errors.New("comment coordinates must be finite numbers")
	}
	if *x < -maxCommentCoordAbsVal || *x > maxCommentCoordAbsVal || *y < -maxCommentCoordAbsVal || *y > maxCommentCoordAbsVal {
		return errors.New("comment coordinates must be within [-100000, 100000]")
	}
	return nil
}

func (s *Server) handleAddDraftComment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		TargetID string   `json:"targetId"`
		Text     string   `json:"text"`
		Author   string   `json:"author"`
		X        *float64 `json:"x"`
		Y        *float64 `json:"y"`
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
	if err := validateCommentPin(req.X, req.Y); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	targetID := strings.TrimSpace(req.TargetID)
	if targetID == "" {
		targetID = "board"
	}
	if len(targetID) > maxCommentTargetBytes {
		writeError(w, http.StatusBadRequest, "targetId exceeds maximum length of 256 bytes")
		return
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

	cmtHex, err := generateRandomHex(6)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate comment id")
		return
	}
	comment := domain.BoardComment{
		ID:        "cmt_" + cmtHex,
		TargetID:  targetID,
		Author:    author,
		Text:      text,
		X:         req.X,
		Y:         req.Y,
		Resolved:  false,
		CreatedAt: time.Now().UTC(),
	}

	errTooManyComments := errors.New("maximum number of comments per draft (500) reached")
	draft, err := s.repo.UpdateDraftComments(r.Context(), id, func(existing []domain.BoardComment) ([]domain.BoardComment, error) {
		if len(existing) >= maxCommentsPerDraft {
			return nil, errTooManyComments
		}
		return append(existing, comment), nil
	})
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "draft not found")
		case errors.Is(err, errTooManyComments):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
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
	body, _ := readLimitedBody(w, r)
	var req struct {
		Resolved *bool `json:"resolved"`
	}
	_ = json.Unmarshal(body, &req)

	errCommentNotFound := errors.New("comment not found")
	draft, err := s.repo.UpdateDraftComments(r.Context(), id, func(existing []domain.BoardComment) ([]domain.BoardComment, error) {
		found := false
		out := make([]domain.BoardComment, len(existing))
		copy(out, existing)
		for i := range out {
			if out[i].ID == commentID {
				if req.Resolved != nil {
					out[i].Resolved = *req.Resolved
				} else {
					out[i].Resolved = !out[i].Resolved
				}
				found = true
				break
			}
		}
		if !found {
			return nil, errCommentNotFound
		}
		return out, nil
	})
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "draft not found")
		case errors.Is(err, errCommentNotFound):
			writeError(w, http.StatusNotFound, "comment not found")
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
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
	if current, curErr := s.repo.GetDraft(r.Context(), id); curErr == nil {
		restored.Revision = current.Revision
	} else {
		restored.Revision = 0
	}
	saved, err := s.repo.SaveDraftChecked(r.Context(), restored)
	if errors.Is(err, store.ErrRevisionConflict) {
		latest, _ := s.repo.GetDraft(r.Context(), id)
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":           "draft was modified by another user",
			"code":            "revision_conflict",
			"currentRevision": latest.Revision,
			"draft":           latest,
		})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	_, _ = s.repo.SaveDraftVersion(r.Context(), domain.DraftVersion{
		DraftID:  id,
		Author:   p.Subject,
		Summary:  "Restored from v" + verID,
		Status:   saved.Status,
		Snapshot: saved,
	})
	s.recordAudit(r, "draft.restore_version", id+":"+verID, http.StatusOK)
	writeJSON(w, http.StatusOK, saved)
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
