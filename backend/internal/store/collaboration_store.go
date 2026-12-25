package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// --- Board Version History ---

func (s *sqlStore) SaveDraftVersion(ctx context.Context, ver domain.DraftVersion) (domain.DraftVersion, error) {
	wsID := WorkspaceFromContext(ctx)
	if ver.CreatedAt.IsZero() {
		ver.CreatedAt = time.Now().UTC()
	}
	if ver.Status == "" {
		ver.Status = domain.NormalizeBoardStatus(string(ver.Snapshot.Status))
	}

	var maxVer sql.NullInt64
	_ = s.db.QueryRowContext(ctx, s.q(`
		SELECT MAX(version) FROM draft_versions WHERE workspace_id = ? AND draft_id = ?
	`), wsID, ver.DraftID).Scan(&maxVer)
	if ver.Version <= 0 {
		if maxVer.Valid {
			ver.Version = int(maxVer.Int64) + 1
		} else {
			ver.Version = 1
		}
	}
	if ver.ID == "" {
		buf := make([]byte, 4)
		_, _ = rand.Read(buf)
		ver.ID = fmt.Sprintf("ver-%d-%s", ver.Version, hex.EncodeToString(buf))
	}

	ver.Snapshot.ShareToken = ""
	ver.Snapshot.IsShared = false
	raw, err := json.Marshal(ver.Snapshot)
	if err != nil {
		return domain.DraftVersion{}, err
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		INSERT INTO draft_versions (workspace_id, id, draft_id, version, author, summary, status, payload_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`), wsID, ver.ID, ver.DraftID, ver.Version, ver.Author, ver.Summary, string(ver.Status), string(raw), ver.CreatedAt.UTC().Format(time.RFC3339Nano))
	if err != nil {
		return domain.DraftVersion{}, err
	}
	return ver, nil
}

func (s *sqlStore) ListDraftVersions(ctx context.Context, draftID string) ([]domain.DraftVersion, error) {
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, draft_id, version, author, summary, status, payload_json, created_at
		FROM draft_versions
		WHERE workspace_id = ? AND draft_id = ?
		ORDER BY version DESC
		LIMIT 50
	`), wsID, draftID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.DraftVersion{}
	for rows.Next() {
		var ver domain.DraftVersion
		var statusStr, payload, createdRaw string
		if err := rows.Scan(&ver.ID, &ver.DraftID, &ver.Version, &ver.Author, &ver.Summary, &statusStr, &payload, &createdRaw); err != nil {
			return nil, err
		}
		ver.Status = domain.NormalizeBoardStatus(statusStr)
		_ = json.Unmarshal([]byte(payload), &ver.Snapshot)
		ver.Snapshot.ShareToken = ""
		ver.Snapshot.IsShared = false
		if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
			ver.CreatedAt = t
		}
		out = append(out, ver)
	}
	return out, rows.Err()
}

func (s *sqlStore) GetDraftVersion(ctx context.Context, draftID, versionID string) (domain.DraftVersion, error) {
	wsID := WorkspaceFromContext(ctx)
	var ver domain.DraftVersion
	var statusStr, payload, createdRaw string
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, draft_id, version, author, summary, status, payload_json, created_at
		FROM draft_versions
		WHERE workspace_id = ? AND draft_id = ? AND id = ?
	`), wsID, draftID, versionID).Scan(&ver.ID, &ver.DraftID, &ver.Version, &ver.Author, &ver.Summary, &statusStr, &payload, &createdRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DraftVersion{}, ErrNotFound
	}
	if err != nil {
		return domain.DraftVersion{}, err
	}
	ver.Status = domain.NormalizeBoardStatus(statusStr)
	_ = json.Unmarshal([]byte(payload), &ver.Snapshot)
	ver.Snapshot.ShareToken = ""
	ver.Snapshot.IsShared = false
	if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
		ver.CreatedAt = t
	}
	return ver, nil
}

// --- User Flows ---

func (s *sqlStore) ListUserFlows(ctx context.Context) ([]domain.UserFlow, error) {
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT payload_json FROM user_flows
		WHERE workspace_id = ?
		ORDER BY updated_at DESC, id ASC
	`), wsID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.UserFlow{}
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var flow domain.UserFlow
		if err := json.Unmarshal([]byte(raw), &flow); err == nil {
			if flow.Steps == nil {
				flow.Steps = []domain.UserFlowStep{}
			}
			out = append(out, flow)
		}
	}
	return out, rows.Err()
}

func (s *sqlStore) SaveUserFlow(ctx context.Context, flow domain.UserFlow) error {
	wsID := WorkspaceFromContext(ctx)
	if flow.UpdatedAt.IsZero() {
		flow.UpdatedAt = time.Now().UTC()
	}
	if flow.Steps == nil {
		flow.Steps = []domain.UserFlowStep{}
	}
	raw, err := json.Marshal(flow)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		INSERT INTO user_flows (workspace_id, id, name, description, payload_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id, id) DO UPDATE SET
			name = excluded.name,
			description = excluded.description,
			payload_json = excluded.payload_json,
			updated_at = excluded.updated_at
	`), wsID, flow.ID, flow.Name, flow.Description, string(raw), flow.UpdatedAt.UTC().Format(time.RFC3339))
	return err
}

func (s *sqlStore) DeleteUserFlow(ctx context.Context, id string) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`DELETE FROM user_flows WHERE workspace_id = ? AND id = ?`), wsID, id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}
