package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	presenceMaxWorkspaces   = 256
	presenceMaxBoardsPerWS  = 200
	presenceMaxParticipants = 64
	presenceEntryTTL        = 45 * time.Second
	boardLockTTL            = 90 * time.Second
	maxClientIDBytes        = 128
	maxDraftIDBytes         = 128
)

type boardPresenceKey struct {
	workspaceID string
	draftID     string
}

type boardPresenceRoom struct {
	participants map[string]domain.BoardPresenceEntry
	lock         *domain.BoardEditLock
	lastAccess   time.Time
}

// BoardPresenceHub tracks ephemeral single-node presence and advisory soft edit locks
// strictly partitioned by (workspaceID, draftID).
type BoardPresenceHub struct {
	mu      sync.Mutex
	rooms   map[boardPresenceKey]*boardPresenceRoom
	nowFunc func() time.Time
}

func newBoardPresenceHub() *BoardPresenceHub {
	return &BoardPresenceHub{
		rooms:   make(map[boardPresenceKey]*boardPresenceRoom),
		nowFunc: func() time.Time { return time.Now().UTC() },
	}
}

func (h *BoardPresenceHub) now() time.Time {
	if h.nowFunc != nil {
		return h.nowFunc()
	}
	return time.Now().UTC()
}

func (h *BoardPresenceHub) cleanupRoomLocked(key boardPresenceKey, room *boardPresenceRoom, now time.Time) {
	cutoff := now.Add(-presenceEntryTTL)
	for cid, entry := range room.participants {
		if !entry.LastSeenAt.After(cutoff) {
			delete(room.participants, cid)
		}
	}
	if room.lock != nil && !room.lock.ExpiresAt.After(now) {
		room.lock = nil
	}
	if len(room.participants) == 0 && room.lock == nil {
		delete(h.rooms, key)
	}
}

func (h *BoardPresenceHub) gcLocked(now time.Time) {
	for key, room := range h.rooms {
		h.cleanupRoomLocked(key, room, now)
	}
}

func (h *BoardPresenceHub) ensureRoomLocked(workspaceID, draftID string, now time.Time) (*boardPresenceRoom, bool) {
	key := boardPresenceKey{workspaceID: workspaceID, draftID: draftID}
	if room, ok := h.rooms[key]; ok {
		h.cleanupRoomLocked(key, room, now)
		if existing, still := h.rooms[key]; still {
			existing.lastAccess = now
			return existing, true
		}
	}

	// Enforce workspace and per-workspace board bounds after GC.
	h.gcLocked(now)
	wsSet := make(map[string]struct{})
	boardsInWS := 0
	for k := range h.rooms {
		wsSet[k.workspaceID] = struct{}{}
		if k.workspaceID == workspaceID {
			boardsInWS++
		}
	}
	if _, exists := wsSet[workspaceID]; !exists && len(wsSet) >= presenceMaxWorkspaces {
		return nil, false
	}
	if boardsInWS >= presenceMaxBoardsPerWS {
		return nil, false
	}

	room := &boardPresenceRoom{
		participants: make(map[string]domain.BoardPresenceEntry),
		lastAccess:   now,
	}
	h.rooms[key] = room
	return room, true
}

func snapshotRoomLocked(room *boardPresenceRoom) ([]domain.BoardPresenceEntry, *domain.BoardEditLock) {
	participants := make([]domain.BoardPresenceEntry, 0, len(room.participants))
	for _, entry := range room.participants {
		participants = append(participants, entry)
	}
	sort.Slice(participants, func(i, j int) bool {
		if participants[i].DisplayName != participants[j].DisplayName {
			return participants[i].DisplayName < participants[j].DisplayName
		}
		return participants[i].ClientID < participants[j].ClientID
	})
	var lockCopy *domain.BoardEditLock
	if room.lock != nil {
		c := *room.lock
		lockCopy = &c
	}
	return participants, lockCopy
}

func (h *BoardPresenceHub) Heartbeat(workspaceID, draftID, clientID, subject, displayName string) ([]domain.BoardPresenceEntry, *domain.BoardEditLock, bool) {
	now := h.now()
	h.mu.Lock()
	defer h.mu.Unlock()

	room, ok := h.ensureRoomLocked(workspaceID, draftID, now)
	if !ok {
		return nil, nil, false
	}
	if _, exists := room.participants[clientID]; !exists && len(room.participants) >= presenceMaxParticipants {
		// Still return current state without inserting beyond cap.
		participants, lockCopy := snapshotRoomLocked(room)
		return participants, lockCopy, true
	}
	room.participants[clientID] = domain.BoardPresenceEntry{
		ClientID:    clientID,
		Subject:     subject,
		DisplayName: displayName,
		LastSeenAt:  now,
	}
	participants, lockCopy := snapshotRoomLocked(room)
	return participants, lockCopy, true
}

func (h *BoardPresenceHub) Leave(workspaceID, draftID, clientID string) {
	now := h.now()
	h.mu.Lock()
	defer h.mu.Unlock()

	key := boardPresenceKey{workspaceID: workspaceID, draftID: draftID}
	room, ok := h.rooms[key]
	if !ok {
		return
	}
	delete(room.participants, clientID)
	h.cleanupRoomLocked(key, room, now)
}

func (h *BoardPresenceHub) AcquireLock(workspaceID, draftID, clientID, subject, displayName string, force bool) (acquired bool, tookOver bool, prevHolder string, lock domain.BoardEditLock, ok bool) {
	now := h.now()
	h.mu.Lock()
	defer h.mu.Unlock()

	room, roomOK := h.ensureRoomLocked(workspaceID, draftID, now)
	if !roomOK {
		return false, false, "", domain.BoardEditLock{}, false
	}
	if room.lock != nil && room.lock.ClientID != clientID && !force {
		return false, false, room.lock.Subject, *room.lock, true
	}

	acquiredAt := now
	if room.lock != nil && room.lock.ClientID == clientID {
		acquiredAt = room.lock.AcquiredAt
	} else if room.lock != nil && room.lock.ClientID != clientID && force {
		tookOver = true
		prevHolder = room.lock.Subject
		if prevHolder == "" {
			prevHolder = room.lock.ClientID
		}
	}

	newLock := domain.BoardEditLock{
		ClientID:    clientID,
		Subject:     subject,
		DisplayName: displayName,
		AcquiredAt:  acquiredAt,
		ExpiresAt:   now.Add(boardLockTTL),
	}
	room.lock = &newLock
	return true, tookOver, prevHolder, newLock, true
}

func (h *BoardPresenceHub) ReleaseLock(workspaceID, draftID, clientID string, force bool) (bool, string) {
	now := h.now()
	h.mu.Lock()
	defer h.mu.Unlock()

	key := boardPresenceKey{workspaceID: workspaceID, draftID: draftID}
	room, ok := h.rooms[key]
	if !ok || room.lock == nil {
		return false, ""
	}
	if !room.lock.ExpiresAt.After(now) {
		room.lock = nil
		h.cleanupRoomLocked(key, room, now)
		return false, ""
	}
	if room.lock.ClientID != clientID && !force {
		return false, ""
	}
	prevHolder := ""
	if force && room.lock.ClientID != clientID {
		prevHolder = room.lock.Subject
		if prevHolder == "" {
			prevHolder = room.lock.ClientID
		}
	}
	room.lock = nil
	h.cleanupRoomLocked(key, room, now)
	return true, prevHolder
}

// GC removes all expired presence entries and locks across rooms.
func (h *BoardPresenceHub) GC() {
	now := h.now()
	h.mu.Lock()
	h.gcLocked(now)
	h.mu.Unlock()
}

func sanitizeClientID(raw string) (string, error) {
	var b strings.Builder
	b.Grow(len(raw))
	for _, ru := range raw {
		if ru < 0x20 || ru == 0x7f {
			continue
		}
		b.WriteRune(ru)
	}
	id := strings.TrimSpace(b.String())
	if id == "" {
		return "", errors.New("clientId is required")
	}
	if len(id) > maxClientIDBytes {
		return "", errors.New("clientId must not exceed 128 bytes")
	}
	return id, nil
}

func (s *Server) resolvePresenceIdentity(r *http.Request, clientDisplayName string) (subject, displayName string) {
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	if s.auth.Enabled() {
		subject = p.Subject
		if subject == "" {
			subject = p.Email
		}
		if subject == "" {
			subject = "authenticated"
		}
		if p.DisplayName != "" {
			displayName = sanitizeDisplayName(p.DisplayName)
		} else {
			displayName = sanitizeDisplayName(subject)
		}
		if displayName == "" {
			displayName = "User"
		}
		return subject, displayName
	}

	subject = p.Subject
	if subject == "" {
		subject = "local"
	}
	displayName = sanitizeDisplayName(clientDisplayName)
	if displayName == "" {
		displayName = "Local User"
	}
	if utf8.RuneCountInString(displayName) > maxDisplayNameRunes {
		displayName = string([]rune(displayName)[:maxDisplayNameRunes])
	}
	return subject, displayName
}

func (s *Server) registerPresenceRoutes() {
	s.mux.HandleFunc("POST /api/drafts/{id}/presence", s.withRole(auth.RoleViewer, s.handlePresenceHeartbeat))
	s.mux.HandleFunc("DELETE /api/drafts/{id}/presence", s.withRole(auth.RoleViewer, s.handlePresenceLeave))
	s.mux.HandleFunc("POST /api/drafts/{id}/lock", s.withRole(auth.RoleEditor, s.handleAcquireBoardLock))
	s.mux.HandleFunc("DELETE /api/drafts/{id}/lock", s.withRole(auth.RoleEditor, s.handleReleaseBoardLock))
}

func (s *Server) handlePresenceHeartbeat(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	if len(draftID) > maxDraftIDBytes {
		writeError(w, http.StatusBadRequest, "draft id must not exceed 128 bytes")
		return
	}
	body, err := readLimitedBodyN(w, r, 4<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		ClientID    string `json:"clientId"`
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	clientID, err := sanitizeClientID(req.ClientID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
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
	wsID := store.WorkspaceFromContext(r.Context())
	subject, displayName := s.resolvePresenceIdentity(r, req.DisplayName)

	participants, lock, ok := s.presence.Heartbeat(wsID, draftID, clientID, subject, displayName)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, "presence capacity reached")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"participants": participants,
		"lock":         lock,
	})
}

func (s *Server) handlePresenceLeave(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	clientID, err := sanitizeClientID(r.URL.Query().Get("clientId"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	wsID := store.WorkspaceFromContext(r.Context())
	s.presence.Leave(wsID, draftID, clientID)
	writeJSON(w, http.StatusOK, map[string]string{"status": "left"})
}

func (s *Server) handleAcquireBoardLock(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	if len(draftID) > maxDraftIDBytes {
		writeError(w, http.StatusBadRequest, "draft id must not exceed 128 bytes")
		return
	}
	body, err := readLimitedBodyN(w, r, 4<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		ClientID    string `json:"clientId"`
		DisplayName string `json:"displayName"`
		Force       bool   `json:"force"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	clientID, err := sanitizeClientID(req.ClientID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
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

	wsID := store.WorkspaceFromContext(r.Context())
	subject, displayName := s.resolvePresenceIdentity(r, req.DisplayName)

	acquired, tookOver, prevHolder, lock, ok := s.presence.AcquireLock(wsID, draftID, clientID, subject, displayName, req.Force)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, "presence capacity reached")
		return
	}
	if !acquired {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "board is locked by another editor",
			"code":  "board_locked",
			"lock":  lock,
		})
		return
	}

	var currentDraft *domain.DraftOverlay
	revision := 0
	if d, err := s.repo.GetDraft(r.Context(), draftID); err == nil {
		revision = d.Revision
		if tookOver {
			dc := d
			currentDraft = &dc
		}
	}

	if tookOver {
		s.recordAudit(r, "draft.lock.takeover", draftID+":"+prevHolder, http.StatusOK)
	}

	resp := map[string]any{
		"acquired": true,
		"lock":     lock,
		"revision": revision,
	}
	if currentDraft != nil {
		resp["draft"] = currentDraft
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleReleaseBoardLock(w http.ResponseWriter, r *http.Request) {
	draftID := strings.TrimSpace(r.PathValue("id"))
	if draftID == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	force := r.URL.Query().Get("force") == "true" || r.URL.Query().Get("force") == "1"
	clientID := strings.TrimSpace(r.URL.Query().Get("clientId"))
	if !force {
		sanitized, err := sanitizeClientID(clientID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		clientID = sanitized
	}
	wsID := store.WorkspaceFromContext(r.Context())
	released, prevHolder := s.presence.ReleaseLock(wsID, draftID, clientID, force)
	if force && released && prevHolder != "" {
		s.recordAudit(r, "draft.lock.force_release", draftID+":"+prevHolder, http.StatusOK)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"released": released,
	})
}
