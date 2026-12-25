package domain

import "time"

// APIToken represents a hashed, revocable, optionally expiring API bearer token stored in the database.
// The raw token secret is never persisted; only its SHA-256 hex digest is stored in TokenHash.
type APIToken struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Prefix     string     `json:"prefix"`
	TokenHash  string     `json:"-"`
	Role       string     `json:"role"`
	Workspaces []string   `json:"workspaces,omitempty"`
	CreatedBy  string     `json:"createdBy,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  *time.Time `json:"expiresAt,omitempty"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
}

// IsActive returns true if the token is neither revoked nor expired at now.
func (t APIToken) IsActive(now time.Time) bool {
	if t.RevokedAt != nil && !t.RevokedAt.IsZero() {
		return false
	}
	if t.ExpiresAt != nil && !t.ExpiresAt.IsZero() && now.After(*t.ExpiresAt) {
		return false
	}
	return true
}

// AuditEvent is an append-only record of an administrative or state-changing operation.
type AuditEvent struct {
	ID          string    `json:"id"`
	Timestamp   time.Time `json:"timestamp"`
	WorkspaceID string    `json:"workspaceId"`
	Actor       string    `json:"actor"`
	AuthMethod  string    `json:"authMethod"`
	Role        string    `json:"role"`
	Action      string    `json:"action"`
	Target      string    `json:"target,omitempty"`
	Status      int       `json:"status"`
	RequestID   string    `json:"requestId,omitempty"`
	RemoteIP    string    `json:"remoteIp,omitempty"`
}

// AuditQuery filters audit log retrieval.
type AuditQuery struct {
	WorkspaceID string
	Action      string
	Actor       string
	Limit       int
}

// RetentionPolicy configures automatic cleanup of stale topology entities and old snapshots.
type RetentionPolicy struct {
	NodeTTL       time.Duration
	SnapshotTTL   time.Duration
	AuditTTL      time.Duration
	CleanupPeriod time.Duration
}

// RetentionResult summarizes how many stale records were purged in a cleanup cycle.
type RetentionResult struct {
	DeletedServices          int64 `json:"deletedServices"`
	DeletedEdges             int64 `json:"deletedEdges"`
	DeletedTopologySnapshots int64 `json:"deletedTopologySnapshots"`
	DeletedAuditEvents       int64 `json:"deletedAuditEvents"`
	DeletedDigestRuns        int64 `json:"deletedDigestRuns"`
}
