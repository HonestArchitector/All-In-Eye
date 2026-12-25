package domain

import (
	"strings"
	"time"
)

// BoardStatus tracks the collaborative approval workflow of an editable DraftOverlay board.
type BoardStatus string

const (
	BoardStatusDraft    BoardStatus = "draft"
	BoardStatusInReview BoardStatus = "in_review"
	BoardStatusApproved BoardStatus = "approved"
	BoardStatusArchived BoardStatus = "archived"
)

// NormalizeBoardStatus returns a canonical BoardStatus (defaults to "draft").
func NormalizeBoardStatus(raw string) BoardStatus {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "in_review", "in-review", "review":
		return BoardStatusInReview
	case "approved":
		return BoardStatusApproved
	case "archived":
		return BoardStatusArchived
	default:
		return BoardStatusDraft
	}
}

// BoardComment represents a discussion comment anchored to a node or edge on a DraftOverlay board.
type BoardComment struct {
	ID        string    `json:"id"`
	TargetID  string    `json:"targetId"` // node ID, edge ID, or "board" for general comment
	Author    string    `json:"author"`
	Text      string    `json:"text"`
	X         *float64  `json:"x,omitempty"`
	Y         *float64  `json:"y,omitempty"`
	Resolved  bool      `json:"resolved"`
	CreatedAt time.Time `json:"createdAt"`
}

// DraftVersion stores an immutable historical snapshot of a DraftOverlay board.
type DraftVersion struct {
	ID        string       `json:"id"`
	DraftID   string       `json:"draftId"`
	Version   int          `json:"version"`
	Author    string       `json:"author,omitempty"`
	Summary   string       `json:"summary,omitempty"`
	Status    BoardStatus  `json:"status"`
	Snapshot  DraftOverlay `json:"snapshot"`
	CreatedAt time.Time    `json:"createdAt"`
}

// UserFlowStep describes one step in a named end-to-end architectural scenario (e.g. "1 -> 2 -> 3").
type UserFlowStep struct {
	Order  int    `json:"order"`
	NodeID string `json:"nodeId"`
	EdgeID string `json:"edgeId,omitempty"`
	Title  string `json:"title"`
	Note   string `json:"note,omitempty"`
}

// UserFlow is a named, step-by-step scenario overlaid on the live architecture map.
type UserFlow struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Steps       []UserFlowStep `json:"steps"`
	UpdatedAt   time.Time      `json:"updatedAt"`
}
