package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestLocalAuthUsersSessionsAndInvites(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("OpenSQLite failed: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := context.Background()
	now := time.Now().UTC()

	// Empty DB counts
	if n, err := repo.CountUsers(ctx); err != nil || n != 0 {
		t.Fatalf("expected 0 users, got %d (%v)", n, err)
	}
	if n, err := repo.CountActiveUsers(ctx); err != nil || n != 0 {
		t.Fatalf("expected 0 active users, got %d (%v)", n, err)
	}

	// BootstrapFirstAdmin succeeds once, then returns ErrAlreadyInitialized.
	admin := domain.LocalUser{
		ID:           "u-admin",
		Email:        "Admin@Example.com",
		DisplayName:  "Admin",
		PasswordHash: "hashed-pw",
		Workspaces:   []string{"default"},
	}
	if err := repo.BootstrapFirstAdmin(ctx, admin); err != nil {
		t.Fatalf("BootstrapFirstAdmin failed: %v", err)
	}
	if err := repo.BootstrapFirstAdmin(ctx, domain.LocalUser{
		ID:           "u-admin-2",
		Email:        "other@example.com",
		PasswordHash: "pw",
	}); !errors.Is(err, ErrAlreadyInitialized) {
		t.Fatalf("expected ErrAlreadyInitialized on second bootstrap, got %v", err)
	}

	// Lookup & list users (case-insensitive email)
	gotAdmin, err := repo.GetUserByEmail(ctx, "admin@example.com")
	if err != nil || gotAdmin.ID != "u-admin" || gotAdmin.Role != "admin" {
		t.Fatalf("unexpected GetUserByEmail: %+v (%v)", gotAdmin, err)
	}
	if _, err := repo.GetUserByEmail(ctx, "missing@example.com"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing email, got %v", err)
	}
	gotByID, err := repo.GetUserByID(ctx, "u-admin")
	if err != nil || gotByID.Email != "admin@example.com" {
		t.Fatalf("unexpected GetUserByID: %+v (%v)", gotByID, err)
	}
	if _, err := repo.GetUserByID(ctx, "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing id, got %v", err)
	}
	if err := repo.TouchUserLogin(ctx, "u-admin", now); err != nil {
		t.Fatalf("TouchUserLogin failed: %v", err)
	}
	if n, _ := repo.CountActiveUsers(ctx); n != 1 {
		t.Fatalf("expected 1 active user, got %d", n)
	}

	// Last-admin protection on UpdateUser and DeleteUser
	demoteRole := "viewer"
	if _, err := repo.UpdateUser(ctx, "u-admin", UserUpdate{Role: &demoteRole}); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("expected ErrLastAdmin demoting sole admin, got %v", err)
	}
	if err := repo.DeleteUser(ctx, "u-admin"); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("expected ErrLastAdmin deleting sole admin, got %v", err)
	}

	// Sessions lifecycle
	sess := domain.UserSession{
		ID:         "s-active",
		UserID:     "u-admin",
		TokenHash:  "tok-active",
		CreatedAt:  formatAuthTime(now.Add(-10 * time.Minute)),
		ExpiresAt:  formatAuthTime(now.Add(2 * time.Hour)),
		LastSeenAt: formatAuthTime(now.Add(-5 * time.Minute)),
		UserAgent:  "test-agent",
		RemoteIP:   "127.0.0.1",
	}
	if err := repo.CreateSession(ctx, sess); err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}
	expiredSess := domain.UserSession{
		ID:         "s-expired",
		UserID:     "u-admin",
		TokenHash:  "tok-expired",
		CreatedAt:  formatAuthTime(now.Add(-48 * time.Hour)),
		ExpiresAt:  formatAuthTime(now.Add(-1 * time.Hour)),
		LastSeenAt: formatAuthTime(now.Add(-2 * time.Hour)),
	}
	if err := repo.CreateSession(ctx, expiredSess); err != nil {
		t.Fatalf("CreateSession expired failed: %v", err)
	}

	idleCutoff := now.Add(-30 * time.Minute)
	gotSess, gotUser, err := repo.LookupActiveSession(ctx, "tok-active", now, idleCutoff)
	if err != nil || gotSess.ID != "s-active" || gotUser.ID != "u-admin" {
		t.Fatalf("unexpected LookupActiveSession: %+v %+v (%v)", gotSess, gotUser, err)
	}
	if _, _, err := repo.LookupActiveSession(ctx, "tok-expired", now, idleCutoff); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for expired session, got %v", err)
	}
	if err := repo.TouchSession(ctx, "s-active", now); err != nil {
		t.Fatalf("TouchSession failed: %v", err)
	}
	if err := repo.RevokeSessionByHash(ctx, "tok-active"); err != nil {
		t.Fatalf("RevokeSessionByHash failed: %v", err)
	}
	if _, _, err := repo.LookupActiveSession(ctx, "tok-active", now, idleCutoff); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after session revoke, got %v", err)
	}
	pruned, err := repo.PruneExpiredSessions(ctx, now, idleCutoff)
	if err != nil || pruned != 2 {
		t.Fatalf("expected 2 pruned sessions, got %d (%v)", pruned, err)
	}

	// Invites lifecycle & AcceptInviteAtomic
	inv := domain.UserInvite{
		ID:         "inv-1",
		Email:      "member@example.com",
		Role:       "editor",
		Workspaces: []string{"default"},
		TokenHash:  "inv-hash-1",
		CreatedBy:  "u-admin",
		CreatedAt:  formatAuthTime(now),
		ExpiresAt:  formatAuthTime(now.Add(24 * time.Hour)),
	}
	if err := repo.CreateInvite(ctx, inv); err != nil {
		t.Fatalf("CreateInvite failed: %v", err)
	}
	revokable := domain.UserInvite{
		ID:        "inv-2",
		Email:     "temp@example.com",
		Role:      "viewer",
		TokenHash: "inv-hash-2",
		CreatedBy: "u-admin",
		CreatedAt: formatAuthTime(now),
		ExpiresAt: formatAuthTime(now.Add(24 * time.Hour)),
	}
	if err := repo.CreateInvite(ctx, revokable); err != nil {
		t.Fatalf("CreateInvite 2 failed: %v", err)
	}
	invites, err := repo.ListInvites(ctx)
	if err != nil || len(invites) != 2 {
		t.Fatalf("expected 2 invites, got %d (%v)", len(invites), err)
	}
	gotInv, err := repo.GetInviteByTokenHash(ctx, "inv-hash-1")
	if err != nil || gotInv.Email != "member@example.com" {
		t.Fatalf("unexpected GetInviteByTokenHash: %+v (%v)", gotInv, err)
	}
	if _, err := repo.GetInviteByTokenHash(ctx, "nope"); !errors.Is(err, ErrInviteNotFound) {
		t.Fatalf("expected ErrInviteNotFound, got %v", err)
	}
	if err := repo.RevokeInvite(ctx, "inv-2"); err != nil {
		t.Fatalf("RevokeInvite failed: %v", err)
	}
	if _, err := repo.AcceptInviteAtomic(ctx, "inv-hash-2", domain.LocalUser{
		ID:           "u-temp",
		Email:        "temp@example.com",
		PasswordHash: "pw",
	}, now); !errors.Is(err, ErrInviteRevoked) {
		t.Fatalf("expected ErrInviteRevoked, got %v", err)
	}

	// Accept valid invite enforces role from invite record, rejects reuse.
	member, err := repo.AcceptInviteAtomic(ctx, "inv-hash-1", domain.LocalUser{
		ID:           "u-member",
		Email:        "member@example.com",
		DisplayName:  "Member",
		PasswordHash: "pw-member",
		Role:         "admin", // must be ignored in favor of invite role "editor"
	}, now)
	if err != nil {
		t.Fatalf("AcceptInviteAtomic failed: %v", err)
	}
	if member.Role != "editor" {
		t.Fatalf("expected invite role 'editor', got %q", member.Role)
	}
	if _, err := repo.AcceptInviteAtomic(ctx, "inv-hash-1", domain.LocalUser{
		ID:           "u-member-2",
		Email:        "member@example.com",
		PasswordHash: "pw",
	}, now); !errors.Is(err, ErrInviteUsed) {
		t.Fatalf("expected ErrInviteUsed on second acceptance, got %v", err)
	}

	// UpdateUser & RevokeUserSessions & DeleteUser on non-admin
	if err := repo.CreateSession(ctx, domain.UserSession{
		ID:         "s-member",
		UserID:     "u-member",
		TokenHash:  "tok-member",
		CreatedAt:  formatAuthTime(now),
		ExpiresAt:  formatAuthTime(now.Add(2 * time.Hour)),
		LastSeenAt: formatAuthTime(now),
	}); err != nil {
		t.Fatalf("CreateSession member failed: %v", err)
	}
	newName := "Member Updated"
	newWorkspaces := []string{"default", "payments"}
	newRole := "viewer"
	updated, err := repo.UpdateUser(ctx, "u-member", UserUpdate{
		DisplayName: &newName,
		Role:        &newRole,
		Workspaces:  &newWorkspaces,
	})
	if err != nil {
		t.Fatalf("UpdateUser failed: %v", err)
	}
	if updated.DisplayName != "Member Updated" || updated.Role != "viewer" || len(updated.Workspaces) != 2 {
		t.Fatalf("unexpected updated user: %+v", updated)
	}
	// Role/workspace change revokes existing sessions.
	if _, _, err := repo.LookupActiveSession(ctx, "tok-member", now, idleCutoff); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected member session revoked after role change, got %v", err)
	}
	if err := repo.RevokeUserSessions(ctx, "u-member"); err != nil {
		t.Fatalf("RevokeUserSessions failed: %v", err)
	}
	if users, err := repo.ListUsers(ctx); err != nil || len(users) != 2 {
		t.Fatalf("expected 2 users, got %d (%v)", len(users), err)
	}
	if err := repo.DeleteUser(ctx, "u-member"); err != nil {
		t.Fatalf("DeleteUser member failed: %v", err)
	}
	if err := repo.DeleteUser(ctx, "u-member"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting missing user, got %v", err)
	}
}
