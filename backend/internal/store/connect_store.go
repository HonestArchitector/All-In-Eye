package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func (s *sqlStore) ListScrapeTargets(ctx context.Context) ([]domain.ScrapeTarget, error) {
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT workspace_id, id, name, kind, endpoint, config_json, secret_enc,
		       created_by, created_at, last_run_at, last_success_at, last_error, discovered_resources
		FROM scrape_targets
		WHERE workspace_id = ?
		ORDER BY created_at DESC, id ASC
	`), wsID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	return scanScrapeTargets(rows)
}

func (s *sqlStore) ListAllScrapeTargets(ctx context.Context) ([]domain.ScrapeTarget, error) {
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT workspace_id, id, name, kind, endpoint, config_json, secret_enc,
		       created_by, created_at, last_run_at, last_success_at, last_error, discovered_resources
		FROM scrape_targets
		ORDER BY workspace_id ASC, created_at DESC, id ASC
	`))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	return scanScrapeTargets(rows)
}

func (s *sqlStore) GetScrapeTarget(ctx context.Context, id string) (domain.ScrapeTarget, error) {
	wsID := WorkspaceFromContext(ctx)
	row := s.db.QueryRowContext(ctx, s.q(`
		SELECT workspace_id, id, name, kind, endpoint, config_json, secret_enc,
		       created_by, created_at, last_run_at, last_success_at, last_error, discovered_resources
		FROM scrape_targets
		WHERE workspace_id = ? AND id = ?
	`), wsID, strings.TrimSpace(id))
	return scanScrapeTargetRow(row)
}

func (s *sqlStore) SaveScrapeTarget(ctx context.Context, target domain.ScrapeTarget) error {
	wsID := WorkspaceFromContext(ctx)
	if target.WorkspaceID == "" {
		target.WorkspaceID = wsID
	}
	if target.CreatedAt.IsZero() {
		target.CreatedAt = time.Now().UTC()
	}
	cfgRaw, err := json.Marshal(target.Config)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		INSERT INTO scrape_targets (
			workspace_id, id, name, kind, endpoint, config_json, secret_enc,
			created_by, created_at, last_run_at, last_success_at, last_error, discovered_resources
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id, id) DO UPDATE SET
			name = excluded.name,
			kind = excluded.kind,
			endpoint = excluded.endpoint,
			config_json = excluded.config_json,
			secret_enc = excluded.secret_enc,
			last_run_at = excluded.last_run_at,
			last_success_at = excluded.last_success_at,
			last_error = excluded.last_error,
			discovered_resources = excluded.discovered_resources
	`),
		wsID,
		target.ID,
		target.Name,
		target.Kind,
		target.Endpoint,
		string(cfgRaw),
		target.SecretEnc,
		target.CreatedBy,
		target.CreatedAt.UTC().Format(time.RFC3339Nano),
		formatOptionalTime(target.LastRunAt),
		formatOptionalTime(target.LastSuccessAt),
		target.LastError,
		target.DiscoveredResources,
	)
	return err
}

func (s *sqlStore) DeleteScrapeTarget(ctx context.Context, id string) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`DELETE FROM scrape_targets WHERE workspace_id = ? AND id = ?`), wsID, strings.TrimSpace(id))
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *sqlStore) UpdateScrapeTargetStatus(ctx context.Context, id string, lastRun, lastSuccess *time.Time, lastError string, discoveredResources int) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`
		UPDATE scrape_targets
		SET last_run_at = ?, last_success_at = ?, last_error = ?, discovered_resources = ?
		WHERE workspace_id = ? AND id = ?
	`),
		formatOptionalTime(lastRun),
		formatOptionalTime(lastSuccess),
		lastError,
		discoveredResources,
		wsID,
		strings.TrimSpace(id),
	)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func scanScrapeTargets(rows *sql.Rows) ([]domain.ScrapeTarget, error) {
	out := []domain.ScrapeTarget{}
	for rows.Next() {
		var t domain.ScrapeTarget
		var cfgRaw, createdRaw, lastRunRaw, lastSuccessRaw string
		if err := rows.Scan(
			&t.WorkspaceID, &t.ID, &t.Name, &t.Kind, &t.Endpoint, &cfgRaw, &t.SecretEnc,
			&t.CreatedBy, &createdRaw, &lastRunRaw, &lastSuccessRaw, &t.LastError, &t.DiscoveredResources,
		); err != nil {
			return nil, err
		}
		populateScrapeTarget(&t, cfgRaw, createdRaw, lastRunRaw, lastSuccessRaw)
		out = append(out, t)
	}
	return out, rows.Err()
}

func scanScrapeTargetRow(row *sql.Row) (domain.ScrapeTarget, error) {
	var t domain.ScrapeTarget
	var cfgRaw, createdRaw, lastRunRaw, lastSuccessRaw string
	err := row.Scan(
		&t.WorkspaceID, &t.ID, &t.Name, &t.Kind, &t.Endpoint, &cfgRaw, &t.SecretEnc,
		&t.CreatedBy, &createdRaw, &lastRunRaw, &lastSuccessRaw, &t.LastError, &t.DiscoveredResources,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ScrapeTarget{}, ErrNotFound
	}
	if err != nil {
		return domain.ScrapeTarget{}, err
	}
	populateScrapeTarget(&t, cfgRaw, createdRaw, lastRunRaw, lastSuccessRaw)
	return t, nil
}

func populateScrapeTarget(t *domain.ScrapeTarget, cfgRaw, createdRaw, lastRunRaw, lastSuccessRaw string) {
	_ = json.Unmarshal([]byte(cfgRaw), &t.Config)
	t.HasSecret = t.SecretEnc != ""
	if parsed, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
		t.CreatedAt = parsed
	}
	t.LastRunAt = parseOptionalTime(lastRunRaw)
	t.LastSuccessAt = parseOptionalTime(lastSuccessRaw)
}

func formatOptionalTime(t *time.Time) string {
	if t == nil || t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func parseOptionalTime(raw string) *time.Time {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return &parsed
	}
	if parsed, err := time.Parse(time.RFC3339, trimmed); err == nil {
		return &parsed
	}
	return nil
}
