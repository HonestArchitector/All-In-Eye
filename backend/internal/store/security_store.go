package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func (s *sqlStore) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *sqlStore) SchemaVersion(ctx context.Context) (int, error) {
	var v sql.NullInt64
	if err := s.db.QueryRowContext(ctx, `SELECT MAX(version) FROM schema_migrations`).Scan(&v); err != nil {
		return 0, err
	}
	if !v.Valid {
		return 0, nil
	}
	return int(v.Int64), nil
}

// TryAcquireLeaderLock attempts to acquire a cluster-wide leader lease.
// On PostgreSQL this uses pg_try_advisory_lock on a dedicated session connection;
// on single-node SQLite it always returns acquired=true.
func (s *sqlStore) TryAcquireLeaderLock(ctx context.Context, lockKey int64) (bool, func(), error) {
	if s.dialect != dialectPostgres {
		return true, func() {}, nil
	}
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return false, nil, err
	}
	var acquired bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock($1)`, lockKey).Scan(&acquired); err != nil {
		_ = conn.Close()
		return false, nil, err
	}
	if !acquired {
		_ = conn.Close()
		return false, func() {}, nil
	}
	release := func() {
		relCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_, _ = conn.ExecContext(relCtx, `SELECT pg_advisory_unlock($1)`, lockKey)
		_ = conn.Close()
	}
	return true, release, nil
}

// --- Hashed API Tokens ---

func (s *sqlStore) CreateAPIToken(ctx context.Context, token domain.APIToken) error {
	if strings.TrimSpace(token.ID) == "" || strings.TrimSpace(token.TokenHash) == "" {
		return fmt.Errorf("token id and hash are required")
	}
	if token.CreatedAt.IsZero() {
		token.CreatedAt = time.Now().UTC()
	}
	wsJSON, _ := json.Marshal(token.Workspaces)
	if len(token.Workspaces) == 0 {
		wsJSON = []byte("[]")
	}
	expiresStr := ""
	if token.ExpiresAt != nil && !token.ExpiresAt.IsZero() {
		expiresStr = token.ExpiresAt.UTC().Format(time.RFC3339)
	}
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO api_tokens (id, name, prefix, token_hash, role, workspaces_json, created_by, created_at, expires_at, revoked_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')
	`), token.ID, token.Name, token.Prefix, token.TokenHash, token.Role, string(wsJSON), token.CreatedBy, token.CreatedAt.UTC().Format(time.RFC3339), expiresStr)
	return err
}

func (s *sqlStore) ListAPITokens(ctx context.Context) ([]domain.APIToken, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, prefix, role, workspaces_json, created_by, created_at, expires_at, revoked_at
		FROM api_tokens
		ORDER BY created_at DESC, id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.APIToken{}
	for rows.Next() {
		var tok domain.APIToken
		var wsJSON, createdRaw, expiresRaw, revokedRaw string
		if err := rows.Scan(&tok.ID, &tok.Name, &tok.Prefix, &tok.Role, &wsJSON, &tok.CreatedBy, &createdRaw, &expiresRaw, &revokedRaw); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(wsJSON), &tok.Workspaces)
		tok.CreatedAt, _ = time.Parse(time.RFC3339, createdRaw)
		if expiresRaw != "" {
			if t, err := time.Parse(time.RFC3339, expiresRaw); err == nil {
				tok.ExpiresAt = &t
			}
		}
		if revokedRaw != "" {
			if t, err := time.Parse(time.RFC3339, revokedRaw); err == nil {
				tok.RevokedAt = &t
			}
		}
		out = append(out, tok)
	}
	return out, rows.Err()
}

func (s *sqlStore) LookupAPITokenByHash(ctx context.Context, tokenHash string) (domain.APIToken, error) {
	var tok domain.APIToken
	var wsJSON, createdRaw, expiresRaw, revokedRaw string
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, name, prefix, token_hash, role, workspaces_json, created_by, created_at, expires_at, revoked_at
		FROM api_tokens
		WHERE token_hash = ?
	`), tokenHash).Scan(&tok.ID, &tok.Name, &tok.Prefix, &tok.TokenHash, &tok.Role, &wsJSON, &tok.CreatedBy, &createdRaw, &expiresRaw, &revokedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.APIToken{}, ErrNotFound
	}
	if err != nil {
		return domain.APIToken{}, err
	}
	_ = json.Unmarshal([]byte(wsJSON), &tok.Workspaces)
	tok.CreatedAt, _ = time.Parse(time.RFC3339, createdRaw)
	if expiresRaw != "" {
		if t, err := time.Parse(time.RFC3339, expiresRaw); err == nil {
			tok.ExpiresAt = &t
		}
	}
	if revokedRaw != "" {
		if t, err := time.Parse(time.RFC3339, revokedRaw); err == nil {
			tok.RevokedAt = &t
		}
	}
	return tok, nil
}

func (s *sqlStore) RevokeAPIToken(ctx context.Context, id string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, s.q(`
		UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at = ''
	`), now, id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// --- Immutable Audit Log ---

func (s *sqlStore) AppendAuditEvent(ctx context.Context, ev domain.AuditEvent) error {
	if ev.Timestamp.IsZero() {
		ev.Timestamp = time.Now().UTC()
	}
	if ev.ID == "" {
		buf := make([]byte, 6)
		_, _ = rand.Read(buf)
		ev.ID = fmt.Sprintf("aud-%d-%s", ev.Timestamp.UnixNano(), hex.EncodeToString(buf))
	}
	if ev.WorkspaceID == "" {
		ev.WorkspaceID = domain.DefaultWorkspaceID
	}
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO audit_events (id, timestamp, workspace_id, actor, auth_method, role, action, target, status, request_id, remote_ip)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`), ev.ID, ev.Timestamp.UTC().Format(time.RFC3339Nano), ev.WorkspaceID, ev.Actor, ev.AuthMethod, ev.Role, ev.Action, ev.Target, ev.Status, ev.RequestID, ev.RemoteIP)
	return err
}

func (s *sqlStore) ListAuditEvents(ctx context.Context, q domain.AuditQuery) ([]domain.AuditEvent, error) {
	limit := q.Limit
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	var where []string
	var args []any
	if strings.TrimSpace(q.WorkspaceID) != "" {
		where = append(where, "workspace_id = ?")
		args = append(args, strings.TrimSpace(q.WorkspaceID))
	}
	if strings.TrimSpace(q.Action) != "" {
		where = append(where, "action = ?")
		args = append(args, strings.TrimSpace(q.Action))
	}
	if strings.TrimSpace(q.Actor) != "" {
		where = append(where, "actor = ?")
		args = append(args, strings.TrimSpace(q.Actor))
	}
	query := `SELECT id, timestamp, workspace_id, actor, auth_method, role, action, target, status, request_id, remote_ip FROM audit_events`
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY timestamp DESC LIMIT ?"
	args = append(args, limit)

	rows, err := s.db.QueryContext(ctx, s.q(query), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.AuditEvent{}
	for rows.Next() {
		var ev domain.AuditEvent
		var tsRaw string
		if err := rows.Scan(&ev.ID, &tsRaw, &ev.WorkspaceID, &ev.Actor, &ev.AuthMethod, &ev.Role, &ev.Action, &ev.Target, &ev.Status, &ev.RequestID, &ev.RemoteIP); err != nil {
			return nil, err
		}
		if t, err := time.Parse(time.RFC3339Nano, tsRaw); err == nil {
			ev.Timestamp = t
		} else if t, err := time.Parse(time.RFC3339, tsRaw); err == nil {
			ev.Timestamp = t
		}
		out = append(out, ev)
	}
	return out, rows.Err()
}

// --- Retention / TTL Cleanup ---

func (s *sqlStore) ApplyRetention(ctx context.Context, policy domain.RetentionPolicy) (domain.RetentionResult, error) {
	var res domain.RetentionResult
	now := time.Now().UTC()

	if policy.NodeTTL > 0 {
		cutoff := now.Add(-policy.NodeTTL).Format(time.RFC3339)
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return res, err
		}
		defer func() { _ = tx.Rollback() }()

		// Remove edges referencing services that are being expired.
		edgeRes, err := tx.ExecContext(ctx, s.q(`
			DELETE FROM edges
			WHERE EXISTS (
				SELECT 1 FROM services s
				WHERE s.workspace_id = edges.workspace_id
				  AND s.last_seen < ?
				  AND (s.id = edges.from_id OR s.id = edges.to_id)
			)
		`), cutoff)
		if err != nil {
			return res, err
		}
		res.DeletedEdges, _ = edgeRes.RowsAffected()

		svcRes, err := tx.ExecContext(ctx, s.q(`DELETE FROM services WHERE last_seen < ?`), cutoff)
		if err != nil {
			return res, err
		}
		res.DeletedServices, _ = svcRes.RowsAffected()

		if err := tx.Commit(); err != nil {
			return res, err
		}
	}

	if policy.SnapshotTTL > 0 {
		cutoff := now.Add(-policy.SnapshotTTL).UTC().Format(snapshotTimeLayout)
		snapRes, err := s.db.ExecContext(ctx, s.q(`DELETE FROM topology_snapshots WHERE created_at < ?`), cutoff)
		if err != nil {
			return res, err
		}
		res.DeletedTopologySnapshots, _ = snapRes.RowsAffected()
	}

	if policy.AuditTTL > 0 {
		cutoff := now.Add(-policy.AuditTTL).Format(time.RFC3339Nano)
		audRes, err := s.db.ExecContext(ctx, s.q(`DELETE FROM audit_events WHERE timestamp < ?`), cutoff)
		if err != nil {
			return res, err
		}
		res.DeletedAuditEvents, _ = audRes.RowsAffected()
	}

	digestTTL := policy.SnapshotTTL
	if digestTTL == 0 {
		digestTTL = policy.AuditTTL
	}
	const minDigestRetention = 8 * 24 * time.Hour
	if digestTTL > 0 && digestTTL < minDigestRetention {
		digestTTL = minDigestRetention
	}
	if digestTTL > 0 {
		cutoff := now.Add(-digestTTL).Format(time.RFC3339)
		runRes, err := s.db.ExecContext(ctx, s.q(`DELETE FROM drift_digest_runs WHERE created_at < ?`), cutoff)
		if err != nil {
			return res, err
		}
		res.DeletedDigestRuns, _ = runRes.RowsAffected()
	}

	return res, nil
}
