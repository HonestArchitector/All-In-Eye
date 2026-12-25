package domain

import "time"

// LocalUser represents a locally managed user account stored in the database.
type LocalUser struct {
	ID           string   `json:"id"`
	Email        string   `json:"email"`
	DisplayName  string   `json:"displayName,omitempty"`
	PasswordHash string   `json:"-"`
	Role         string   `json:"role"`
	Workspaces   []string `json:"workspaces,omitempty"`
	Source       string   `json:"source,omitempty"`
	ExternalID   string   `json:"externalId,omitempty"`
	DisabledAt   string   `json:"disabledAt,omitempty"`
	CreatedAt    string   `json:"createdAt"`
	UpdatedAt    string   `json:"updatedAt"`
	LastLoginAt  string   `json:"lastLoginAt,omitempty"`
}

// UserSession represents an opaque server-side browser session backed by a hashed cookie token.
type UserSession struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	TokenHash  string `json:"-"`
	CreatedAt  string `json:"createdAt"`
	ExpiresAt  string `json:"expiresAt"`
	LastSeenAt string `json:"lastSeenAt"`
	UserAgent  string `json:"userAgent,omitempty"`
	RemoteIP   string `json:"remoteIp,omitempty"`
	RevokedAt  string `json:"revokedAt,omitempty"`
}

// UserInvite represents a single-use, expiring invitation to join the instance.
type UserInvite struct {
	ID         string   `json:"id"`
	Email      string   `json:"email,omitempty"`
	Role       string   `json:"role"`
	Workspaces []string `json:"workspaces,omitempty"`
	TokenHash  string   `json:"-"`
	CreatedBy  string   `json:"createdBy,omitempty"`
	CreatedAt  string   `json:"createdAt"`
	ExpiresAt  string   `json:"expiresAt"`
	AcceptedAt string   `json:"acceptedAt,omitempty"`
	AcceptedBy string   `json:"acceptedBy,omitempty"`
	RevokedAt  string   `json:"revokedAt,omitempty"`
}

// BoardPresenceEntry describes a viewer or editor currently viewing a draft board.
type BoardPresenceEntry struct {
	ClientID    string    `json:"clientId"`
	Subject     string    `json:"subject"`
	DisplayName string    `json:"displayName"`
	LastSeenAt  time.Time `json:"lastSeenAt"`
}

// BoardEditLock describes an advisory soft edit lock held on a draft board.
type BoardEditLock struct {
	ClientID    string    `json:"clientId"`
	Subject     string    `json:"subject"`
	DisplayName string    `json:"displayName"`
	AcquiredAt  time.Time `json:"acquiredAt"`
	ExpiresAt   time.Time `json:"expiresAt"`
}
