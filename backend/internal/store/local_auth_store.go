package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// Fixed-width UTC RFC3339Nano format guarantees lexicographical order matches chronological order
// in both SQLite and PostgreSQL TEXT comparisons.
const authTimestampLayout = "2006-01-02T15:04:05.000000000Z"

const bootstrapAdvisoryLockKey int64 = 7861746174

func formatAuthTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(authTimestampLayout)
}

func isUniqueConstraintErr(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") ||
		strings.Contains(msg, "duplicate key") ||
		strings.Contains(msg, "23505")
}

// beginAuthWriteTx starts an atomic write transaction.
// On SQLite it relies on SetMaxOpenConns(1) single-connection serialization.
// On PostgreSQL it starts a normal transaction and optionally acquires a transaction-scoped advisory lock.
func (s *sqlStore) beginAuthWriteTx(ctx context.Context, advisoryLockKey int64) (*sql.Tx, func(), error) {
	if s.dialect == dialectSQLite {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return nil, nil, err
		}
		return tx, func() { _ = tx.Rollback() }, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	if advisoryLockKey != 0 {
		if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1)`, advisoryLockKey); err != nil {
			_ = tx.Rollback()
			return nil, nil, err
		}
	}
	return tx, func() { _ = tx.Rollback() }, nil
}

func marshalWorkspaces(ws []string) string {
	if len(ws) == 0 {
		return "[]"
	}
	b, err := json.Marshal(ws)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func unmarshalWorkspaces(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func scanLocalUser(row rowScanner) (domain.LocalUser, error) {
	var u domain.LocalUser
	var wsJSON string
	if err := row.Scan(
		&u.ID,
		&u.Email,
		&u.DisplayName,
		&u.PasswordHash,
		&u.Role,
		&wsJSON,
		&u.Source,
		&u.ExternalID,
		&u.DisabledAt,
		&u.CreatedAt,
		&u.UpdatedAt,
		&u.LastLoginAt,
	); err != nil {
		return domain.LocalUser{}, err
	}
	u.Workspaces = unmarshalWorkspaces(wsJSON)
	return u, nil
}

func scanUserInvite(row rowScanner) (domain.UserInvite, error) {
	var inv domain.UserInvite
	var wsJSON string
	if err := row.Scan(
		&inv.ID,
		&inv.Email,
		&inv.Role,
		&wsJSON,
		&inv.TokenHash,
		&inv.CreatedBy,
		&inv.CreatedAt,
		&inv.ExpiresAt,
		&inv.AcceptedAt,
		&inv.AcceptedBy,
		&inv.RevokedAt,
	); err != nil {
		return domain.UserInvite{}, err
	}
	inv.Workspaces = unmarshalWorkspaces(wsJSON)
	return inv, nil
}

func (s *sqlStore) CountUsers(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

func (s *sqlStore) CountActiveUsers(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE disabled_at = ''`).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

func (s *sqlStore) BootstrapFirstAdmin(ctx context.Context, user domain.LocalUser) error {
	user.Email = strings.ToLower(strings.TrimSpace(user.Email))
	if strings.TrimSpace(user.ID) == "" || user.Email == "" || user.PasswordHash == "" {
		return fmt.Errorf("user id, email, and password hash are required")
	}
	if user.Source == "" {
		user.Source = "local"
	}
	user.Role = "admin"
	nowStr := formatAuthTime(time.Now().UTC())
	if user.CreatedAt == "" {
		user.CreatedAt = nowStr
	}
	if user.UpdatedAt == "" {
		user.UpdatedAt = user.CreatedAt
	}

	tx, rollback, err := s.beginAuthWriteTx(ctx, bootstrapAdvisoryLockKey)
	if err != nil {
		return err
	}
	defer rollback()

	var total int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&total); err != nil {
		return err
	}
	if total > 0 {
		return ErrAlreadyInitialized
	}

	_, err = tx.ExecContext(ctx, s.q(`
		INSERT INTO users (id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
	`), user.ID, user.Email, user.DisplayName, user.PasswordHash, user.Role, marshalWorkspaces(user.Workspaces), user.Source, user.ExternalID, user.CreatedAt, user.UpdatedAt, user.LastLoginAt)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return ErrAlreadyInitialized
		}
		return err
	}
	return tx.Commit()
}

func (s *sqlStore) GetUserByEmail(ctx context.Context, email string) (domain.LocalUser, error) {
	norm := strings.ToLower(strings.TrimSpace(email))
	row := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at
		FROM users WHERE email = ?
	`), norm)
	u, err := scanLocalUser(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.LocalUser{}, ErrNotFound
	}
	return u, err
}

func (s *sqlStore) GetUserByID(ctx context.Context, id string) (domain.LocalUser, error) {
	row := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at
		FROM users WHERE id = ?
	`), strings.TrimSpace(id))
	u, err := scanLocalUser(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.LocalUser{}, ErrNotFound
	}
	return u, err
}

func (s *sqlStore) ListUsers(ctx context.Context) ([]domain.LocalUser, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at
		FROM users
		ORDER BY created_at ASC, email ASC
	`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.LocalUser{}
	for rows.Next() {
		u, scanErr := scanLocalUser(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *sqlStore) UpdateUser(ctx context.Context, id string, patch UserUpdate) (domain.LocalUser, error) {
	id = strings.TrimSpace(id)
	tx, rollback, err := s.beginAuthWriteTx(ctx, bootstrapAdvisoryLockKey)
	if err != nil {
		return domain.LocalUser{}, err
	}
	defer rollback()

	existing, err := scanLocalUser(tx.QueryRowContext(ctx, s.q(`
		SELECT id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at
		FROM users WHERE id = ?
	`), id))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.LocalUser{}, ErrNotFound
	}
	if err != nil {
		return domain.LocalUser{}, err
	}

	next := existing
	revokeSessions := false

	if patch.DisplayName != nil {
		next.DisplayName = strings.TrimSpace(*patch.DisplayName)
	}
	if patch.Role != nil {
		newRole := strings.ToLower(strings.TrimSpace(*patch.Role))
		if newRole != existing.Role {
			next.Role = newRole
			revokeSessions = true
		}
	}
	if patch.Workspaces != nil {
		var normalized []string
		if len(*patch.Workspaces) > 0 {
			normalized = append([]string(nil), (*patch.Workspaces)...)
		}
		if !reflect.DeepEqual(existing.Workspaces, normalized) {
			next.Workspaces = normalized
			revokeSessions = true
		}
	}
	if patch.DisabledAt != nil {
		if *patch.DisabledAt != existing.DisabledAt {
			next.DisabledAt = *patch.DisabledAt
			if next.DisabledAt != "" {
				revokeSessions = true
			}
		}
	}
	if patch.NewPasswordHash != nil && *patch.NewPasswordHash != "" {
		next.PasswordHash = *patch.NewPasswordHash
		revokeSessions = true
	}

	wasActiveAdmin := existing.Role == "admin" && existing.DisabledAt == ""
	isActiveAdmin := next.Role == "admin" && next.DisabledAt == ""
	if wasActiveAdmin && !isActiveAdmin {
		var otherAdmins int
		if err := tx.QueryRowContext(ctx, s.q(`
			SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at = '' AND id != ?
		`), id).Scan(&otherAdmins); err != nil {
			return domain.LocalUser{}, err
		}
		if otherAdmins == 0 {
			return domain.LocalUser{}, ErrLastAdmin
		}
	}

	nowStr := formatAuthTime(time.Now().UTC())
	next.UpdatedAt = nowStr

	if _, err := tx.ExecContext(ctx, s.q(`
		UPDATE users
		SET display_name = ?, password_hash = ?, role = ?, workspaces_json = ?, disabled_at = ?, updated_at = ?
		WHERE id = ?
	`), next.DisplayName, next.PasswordHash, next.Role, marshalWorkspaces(next.Workspaces), next.DisabledAt, next.UpdatedAt, id); err != nil {
		return domain.LocalUser{}, err
	}

	if revokeSessions {
		if _, err := tx.ExecContext(ctx, s.q(`
			UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at = ''
		`), nowStr, id); err != nil {
			return domain.LocalUser{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return domain.LocalUser{}, err
	}
	return next, nil
}

func (s *sqlStore) DeleteUser(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	tx, rollback, err := s.beginAuthWriteTx(ctx, bootstrapAdvisoryLockKey)
	if err != nil {
		return err
	}
	defer rollback()

	existing, err := scanLocalUser(tx.QueryRowContext(ctx, s.q(`
		SELECT id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at
		FROM users WHERE id = ?
	`), id))
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}

	if existing.Role == "admin" && existing.DisabledAt == "" {
		var otherAdmins int
		if err := tx.QueryRowContext(ctx, s.q(`
			SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at = '' AND id != ?
		`), id).Scan(&otherAdmins); err != nil {
			return err
		}
		if otherAdmins == 0 {
			return ErrLastAdmin
		}
	}

	if _, err := tx.ExecContext(ctx, s.q(`DELETE FROM user_sessions WHERE user_id = ?`), id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, s.q(`DELETE FROM users WHERE id = ?`), id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *sqlStore) TouchUserLogin(ctx context.Context, id string, at time.Time) error {
	atStr := formatAuthTime(at)
	_, err := s.db.ExecContext(ctx, s.q(`UPDATE users SET last_login_at = ? WHERE id = ?`), atStr, strings.TrimSpace(id))
	return err
}

func (s *sqlStore) CreateSession(ctx context.Context, session domain.UserSession) error {
	if strings.TrimSpace(session.ID) == "" || strings.TrimSpace(session.UserID) == "" || strings.TrimSpace(session.TokenHash) == "" {
		return fmt.Errorf("session id, user id, and token hash are required")
	}
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO user_sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, user_agent, remote_ip, revoked_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')
	`), session.ID, session.UserID, session.TokenHash, session.CreatedAt, session.ExpiresAt, session.LastSeenAt, session.UserAgent, session.RemoteIP)
	return err
}

func (s *sqlStore) LookupActiveSession(ctx context.Context, tokenHash string, now, idleCutoff time.Time) (domain.UserSession, domain.LocalUser, error) {
	var sess domain.UserSession
	var u domain.LocalUser
	var wsJSON string
	nowStr := formatAuthTime(now)
	idleStr := formatAuthTime(idleCutoff)

	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT
			s.id, s.user_id, s.token_hash, s.created_at, s.expires_at, s.last_seen_at, s.user_agent, s.remote_ip, s.revoked_at,
			u.id, u.email, u.display_name, u.password_hash, u.role, u.workspaces_json, u.source, u.external_id, u.disabled_at, u.created_at, u.updated_at, u.last_login_at
		FROM user_sessions s
		INNER JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?
		  AND s.revoked_at = ''
		  AND s.expires_at > ?
		  AND s.last_seen_at > ?
		  AND u.disabled_at = ''
	`), tokenHash, nowStr, idleStr).Scan(
		&sess.ID, &sess.UserID, &sess.TokenHash, &sess.CreatedAt, &sess.ExpiresAt, &sess.LastSeenAt, &sess.UserAgent, &sess.RemoteIP, &sess.RevokedAt,
		&u.ID, &u.Email, &u.DisplayName, &u.PasswordHash, &u.Role, &wsJSON, &u.Source, &u.ExternalID, &u.DisabledAt, &u.CreatedAt, &u.UpdatedAt, &u.LastLoginAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.UserSession{}, domain.LocalUser{}, ErrNotFound
	}
	if err != nil {
		return domain.UserSession{}, domain.LocalUser{}, err
	}
	u.Workspaces = unmarshalWorkspaces(wsJSON)
	return sess, u, nil
}

func (s *sqlStore) TouchSession(ctx context.Context, sessionID string, now time.Time) error {
	nowStr := formatAuthTime(now)
	_, err := s.db.ExecContext(ctx, s.q(`
		UPDATE user_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at = ''
	`), nowStr, sessionID)
	return err
}

func (s *sqlStore) RevokeSessionByHash(ctx context.Context, tokenHash string) error {
	if strings.TrimSpace(tokenHash) == "" {
		return nil
	}
	nowStr := formatAuthTime(time.Now().UTC())
	_, err := s.db.ExecContext(ctx, s.q(`
		UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at = ''
	`), nowStr, tokenHash)
	return err
}

func (s *sqlStore) RevokeUserSessions(ctx context.Context, userID string) error {
	nowStr := formatAuthTime(time.Now().UTC())
	_, err := s.db.ExecContext(ctx, s.q(`
		UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at = ''
	`), nowStr, strings.TrimSpace(userID))
	return err
}

func (s *sqlStore) PruneExpiredSessions(ctx context.Context, now, idleCutoff time.Time) (int64, error) {
	nowStr := formatAuthTime(now)
	idleStr := formatAuthTime(idleCutoff)
	res, err := s.db.ExecContext(ctx, s.q(`
		DELETE FROM user_sessions
		WHERE revoked_at != '' OR expires_at <= ? OR last_seen_at <= ?
	`), nowStr, idleStr)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (s *sqlStore) CreateInvite(ctx context.Context, invite domain.UserInvite) error {
	invite.Email = strings.ToLower(strings.TrimSpace(invite.Email))
	if strings.TrimSpace(invite.ID) == "" || strings.TrimSpace(invite.TokenHash) == "" {
		return fmt.Errorf("invite id and token hash are required")
	}
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO user_invites (id, email, role, workspaces_json, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by, revoked_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', '')
	`), invite.ID, invite.Email, invite.Role, marshalWorkspaces(invite.Workspaces), invite.TokenHash, invite.CreatedBy, invite.CreatedAt, invite.ExpiresAt)
	return err
}

func (s *sqlStore) ListInvites(ctx context.Context) ([]domain.UserInvite, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, email, role, workspaces_json, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by, revoked_at
		FROM user_invites
		ORDER BY created_at DESC, id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.UserInvite{}
	for rows.Next() {
		inv, scanErr := scanUserInvite(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

func (s *sqlStore) GetInviteByTokenHash(ctx context.Context, hash string) (domain.UserInvite, error) {
	row := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, email, role, workspaces_json, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by, revoked_at
		FROM user_invites WHERE token_hash = ?
	`), hash)
	inv, err := scanUserInvite(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.UserInvite{}, ErrInviteNotFound
	}
	return inv, err
}

func (s *sqlStore) RevokeInvite(ctx context.Context, id string) error {
	nowStr := formatAuthTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, s.q(`
		UPDATE user_invites SET revoked_at = ? WHERE id = ? AND revoked_at = '' AND accepted_at = ''
	`), nowStr, strings.TrimSpace(id))
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrInviteNotFound
	}
	return nil
}

func (s *sqlStore) AcceptInviteAtomic(ctx context.Context, tokenHash string, user domain.LocalUser, now time.Time) (domain.LocalUser, error) {
	nowStr := formatAuthTime(now)
	user.Email = strings.ToLower(strings.TrimSpace(user.Email))
	if strings.TrimSpace(user.ID) == "" || user.Email == "" || user.PasswordHash == "" {
		return domain.LocalUser{}, fmt.Errorf("user id, email, and password hash are required")
	}

	tx, rollback, err := s.beginAuthWriteTx(ctx, bootstrapAdvisoryLockKey)
	if err != nil {
		return domain.LocalUser{}, err
	}
	defer rollback()

	inv, err := scanUserInvite(tx.QueryRowContext(ctx, s.q(`
		SELECT id, email, role, workspaces_json, token_hash, created_by, created_at, expires_at, accepted_at, accepted_by, revoked_at
		FROM user_invites WHERE token_hash = ?
	`), tokenHash))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.LocalUser{}, ErrInviteNotFound
	}
	if err != nil {
		return domain.LocalUser{}, err
	}
	if inv.RevokedAt != "" {
		return domain.LocalUser{}, ErrInviteRevoked
	}
	if inv.AcceptedAt != "" {
		return domain.LocalUser{}, ErrInviteUsed
	}
	if inv.ExpiresAt <= nowStr {
		return domain.LocalUser{}, ErrInviteExpired
	}
	if inv.Email != "" && inv.Email != user.Email {
		return domain.LocalUser{}, ErrInviteInvalid
	}

	res, err := tx.ExecContext(ctx, s.q(`
		UPDATE user_invites
		SET accepted_at = ?, accepted_by = ?
		WHERE token_hash = ? AND accepted_at = '' AND revoked_at = '' AND expires_at > ?
	`), nowStr, user.ID, tokenHash, nowStr)
	if err != nil {
		return domain.LocalUser{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil || affected != 1 {
		return domain.LocalUser{}, ErrInviteUsed
	}

	// Strictly enforce role and workspaces from the invite record, never from caller input.
	created := domain.LocalUser{
		ID:           user.ID,
		Email:        user.Email,
		DisplayName:  strings.TrimSpace(user.DisplayName),
		PasswordHash: user.PasswordHash,
		Role:         inv.Role,
		Workspaces:   inv.Workspaces,
		Source:       "local",
		CreatedAt:    nowStr,
		UpdatedAt:    nowStr,
		LastLoginAt:  nowStr,
	}

	if _, err := tx.ExecContext(ctx, s.q(`
		INSERT INTO users (id, email, display_name, password_hash, role, workspaces_json, source, external_id, disabled_at, created_at, updated_at, last_login_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?)
	`), created.ID, created.Email, created.DisplayName, created.PasswordHash, created.Role, marshalWorkspaces(created.Workspaces), created.Source, created.CreatedAt, created.UpdatedAt, created.LastLoginAt); err != nil {
		if isUniqueConstraintErr(err) {
			return domain.LocalUser{}, ErrEmailExists
		}
		return domain.LocalUser{}, err
	}

	if err := tx.Commit(); err != nil {
		return domain.LocalUser{}, err
	}
	return created, nil
}
