package domain

import "time"

// DefaultWorkspaceID is the built-in workspace used when no X-Atlas-Workspace header is provided.
const DefaultWorkspaceID = "default"

// Workspace isolates topologies, drafts, layouts, and release snapshots for multi-tenant setups.
type Workspace struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
}

// SharedDraftView is the read-only payload returned for a public draft share link.
type SharedDraftView struct {
	WorkspaceID   string       `json:"workspaceId"`
	WorkspaceName string       `json:"workspaceName"`
	Draft         DraftOverlay `json:"draft"`
	Topology      Topology     `json:"topology"`
}
