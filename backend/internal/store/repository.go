package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

var (
	ErrNotFound           = errors.New("not found")
	ErrConflict           = errors.New("already exists")
	ErrRevisionConflict   = errors.New("draft revision conflict")
	ErrAlreadyInitialized = errors.New("instance already initialized")
	ErrLastAdmin          = errors.New("cannot remove or demote the last active admin")
	ErrInviteNotFound     = errors.New("invite not found")
	ErrInviteInvalid      = errors.New("invite is invalid")
	ErrInviteExpired      = errors.New("invite has expired")
	ErrInviteRevoked      = errors.New("invite has been revoked")
	ErrInviteUsed         = errors.New("invite has already been used")
	ErrEmailExists        = errors.New("email already exists")
)

// UserUpdate holds optional fields to update on an existing LocalUser.
type UserUpdate struct {
	Role            *string
	Workspaces      *[]string
	DisplayName     *string
	DisabledAt      *string
	NewPasswordHash *string
}

type workspaceContextKey struct{}

// WithWorkspace attaches a workspace ID to ctx for multi-tenant repository operations.
func WithWorkspace(ctx context.Context, workspaceID string) context.Context {
	id := strings.TrimSpace(workspaceID)
	if id == "" {
		id = domain.DefaultWorkspaceID
	}
	return context.WithValue(ctx, workspaceContextKey{}, id)
}

// WorkspaceFromContext extracts the active workspace ID from ctx, defaulting to "default".
func WorkspaceFromContext(ctx context.Context) string {
	if ctx == nil {
		return domain.DefaultWorkspaceID
	}
	if id, ok := ctx.Value(workspaceContextKey{}).(string); ok && strings.TrimSpace(id) != "" {
		return id
	}
	return domain.DefaultWorkspaceID
}

// Repository abstracts persistence so SQLite (Docker MVP) and PostgreSQL (Enterprise)
// share the exact same contract across ingestion, MCP, and HTTP API layers.
type Repository interface {
	// Multi-tenant workspace management
	ListWorkspaces(ctx context.Context) ([]domain.Workspace, error)
	CreateWorkspace(ctx context.Context, ws domain.Workspace) error
	DeleteWorkspace(ctx context.Context, id string) error

	// Topology & ingestion (scoped by WorkspaceFromContext(ctx))
	ApplyBatch(ctx context.Context, batch domain.IngestBatch) error
	UpdateServiceOwner(ctx context.Context, serviceID, owner string, locked bool) (domain.Service, error)
	GetTopology(ctx context.Context) (domain.Topology, error)
	ResetTopology(ctx context.Context) error

	// Service code-architecture snapshots (Iris facts.json)
	SaveSnapshot(ctx context.Context, snap domain.ServiceSnapshot) error
	GetSnapshot(ctx context.Context, serviceID string) (domain.ServiceSnapshot, error)
	ListSnapshots(ctx context.Context) ([]domain.ServiceSnapshot, error)

	// Canvas node layout positions
	GetLayout(ctx context.Context) (map[string]domain.NodePosition, error)
	SaveLayout(ctx context.Context, positions map[string]domain.NodePosition) error

	// Editable draft boards, collaboration & public read-only share links
	ListDrafts(ctx context.Context) ([]domain.DraftOverlay, error)
	GetDraft(ctx context.Context, id string) (domain.DraftOverlay, error)
	SaveDraft(ctx context.Context, draft domain.DraftOverlay) error
	SaveDraftChecked(ctx context.Context, draft domain.DraftOverlay) (domain.DraftOverlay, error)
	UpdateDraftComments(ctx context.Context, draftID string, mutate func([]domain.BoardComment) ([]domain.BoardComment, error)) (domain.DraftOverlay, error)
	DeleteDraft(ctx context.Context, id string) error
	SetDraftShareToken(ctx context.Context, draftID, shareToken string) (domain.DraftOverlay, error)
	SetDraftShare(ctx context.Context, draftID, shareToken string, expiresAt *time.Time) (domain.DraftOverlay, error)
	GetSharedDraft(ctx context.Context, shareToken string) (domain.SharedDraftView, error)
	SaveDraftVersion(ctx context.Context, ver domain.DraftVersion) (domain.DraftVersion, error)
	ListDraftVersions(ctx context.Context, draftID string) ([]domain.DraftVersion, error)
	GetDraftVersion(ctx context.Context, draftID, versionID string) (domain.DraftVersion, error)

	// User Flows (step-by-step architectural scenarios)
	ListUserFlows(ctx context.Context) ([]domain.UserFlow, error)
	SaveUserFlow(ctx context.Context, flow domain.UserFlow) error
	DeleteUserFlow(ctx context.Context, id string) error

	// Release-to-release topology snapshots
	SaveTopologySnapshot(ctx context.Context, snap domain.TopologySnapshot) error
	ListTopologySnapshots(ctx context.Context) ([]domain.TopologySnapshotMeta, error)
	ListRecentTopologySnapshots(ctx context.Context, limit int) ([]domain.TopologySnapshot, error)
	GetTopologySnapshot(ctx context.Context, id string) (domain.TopologySnapshot, error)
	DeleteTopologySnapshot(ctx context.Context, id string) error
	PruneAutoDigestSnapshots(ctx context.Context, prefix string, keepMax int) (int64, error)

	// Architecture drift digest runs
	ClaimDigestRun(ctx context.Context, run domain.DriftDigestRun) (bool, error)
	CompleteDigestRun(ctx context.Context, id, status, fromSnapID, toSnapID string, hasChanges bool, summaryText, errorSummary string) error
	ListDigestRuns(ctx context.Context, limit int) ([]domain.DriftDigestRun, error)

	// Hashed revocable API tokens
	CreateAPIToken(ctx context.Context, token domain.APIToken) error
	ListAPITokens(ctx context.Context) ([]domain.APIToken, error)
	LookupAPITokenByHash(ctx context.Context, tokenHash string) (domain.APIToken, error)
	RevokeAPIToken(ctx context.Context, id string) error

	// Immutable audit log
	AppendAuditEvent(ctx context.Context, ev domain.AuditEvent) error
	ListAuditEvents(ctx context.Context, q domain.AuditQuery) ([]domain.AuditEvent, error)

	// Local auth users, sessions, and single-use invites (instance-global)
	CountUsers(ctx context.Context) (int, error)
	CountActiveUsers(ctx context.Context) (int, error)
	BootstrapFirstAdmin(ctx context.Context, user domain.LocalUser) error
	GetUserByEmail(ctx context.Context, email string) (domain.LocalUser, error)
	GetUserByID(ctx context.Context, id string) (domain.LocalUser, error)
	ListUsers(ctx context.Context) ([]domain.LocalUser, error)
	UpdateUser(ctx context.Context, id string, patch UserUpdate) (domain.LocalUser, error)
	DeleteUser(ctx context.Context, id string) error
	TouchUserLogin(ctx context.Context, id string, at time.Time) error
	CreateSession(ctx context.Context, session domain.UserSession) error
	LookupActiveSession(ctx context.Context, tokenHash string, now, idleCutoff time.Time) (domain.UserSession, domain.LocalUser, error)
	TouchSession(ctx context.Context, sessionID string, now time.Time) error
	RevokeSessionByHash(ctx context.Context, tokenHash string) error
	RevokeUserSessions(ctx context.Context, userID string) error
	PruneExpiredSessions(ctx context.Context, now, idleCutoff time.Time) (int64, error)
	CreateInvite(ctx context.Context, invite domain.UserInvite) error
	ListInvites(ctx context.Context) ([]domain.UserInvite, error)
	GetInviteByTokenHash(ctx context.Context, hash string) (domain.UserInvite, error)
	RevokeInvite(ctx context.Context, id string) error
	AcceptInviteAtomic(ctx context.Context, tokenHash string, user domain.LocalUser, now time.Time) (domain.LocalUser, error)

	// Manually attached infrastructure scrape targets (+ Connect)
	ListScrapeTargets(ctx context.Context) ([]domain.ScrapeTarget, error)
	ListAllScrapeTargets(ctx context.Context) ([]domain.ScrapeTarget, error)
	GetScrapeTarget(ctx context.Context, id string) (domain.ScrapeTarget, error)
	SaveScrapeTarget(ctx context.Context, target domain.ScrapeTarget) error
	DeleteScrapeTarget(ctx context.Context, id string) error
	UpdateScrapeTargetStatus(ctx context.Context, id string, lastRun, lastSuccess *time.Time, lastError string, discoveredResources int) error

	// Operations, HA & Retention
	Ping(ctx context.Context) error
	SchemaVersion(ctx context.Context) (int, error)
	ApplyRetention(ctx context.Context, policy domain.RetentionPolicy) (domain.RetentionResult, error)
	TryAcquireLeaderLock(ctx context.Context, lockKey int64) (acquired bool, release func(), err error)

	Close() error
}

// IsPostgresDSN returns true if dsn targets a PostgreSQL server.
func IsPostgresDSN(dsn string) bool {
	lower := strings.ToLower(strings.TrimSpace(dsn))
	return strings.HasPrefix(lower, "postgres://") || strings.HasPrefix(lower, "postgresql://")
}

// Open selects PostgreSQL or SQLite automatically based on the DSN format.
func Open(dsn string) (Repository, error) {
	if IsPostgresDSN(dsn) {
		return OpenPostgres(dsn)
	}
	return OpenSQLite(dsn)
}
