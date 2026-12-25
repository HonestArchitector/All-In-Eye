package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// ListRecentTopologySnapshots returns the most recent topology snapshots (with full topology) for the active workspace.
// limit is clamped to [1, 50].
func (s *sqlStore) ListRecentTopologySnapshots(ctx context.Context, limit int) ([]domain.TopologySnapshot, error) {
	if limit < 1 {
		limit = 1
	} else if limit > 50 {
		limit = 50
	}
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, label, topology_json, created_at
		FROM topology_snapshots
		WHERE workspace_id = ?
		ORDER BY created_at DESC, id DESC
		LIMIT ?
	`), wsID, limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.TopologySnapshot{}
	for rows.Next() {
		var id, label, raw, createdRaw string
		if err := rows.Scan(&id, &label, &raw, &createdRaw); err != nil {
			return nil, err
		}
		var topo domain.Topology
		if err := json.Unmarshal([]byte(raw), &topo); err != nil {
			continue
		}
		createdAt := parseSnapshotTime(createdRaw)
		out = append(out, domain.TopologySnapshot{
			TopologySnapshotMeta: domain.BuildSnapshotMeta(id, label, createdAt, topo),
			Topology:             topo,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Re-sort by parsed timestamp so legacy RFC3339 rows and nanosecond rows order accurately within the same second.
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.After(out[j].CreatedAt)
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}

// PruneAutoDigestSnapshots removes older auto-digest snapshots matching prefix beyond keepMax for the active workspace.
// Manual snapshots that do not match prefix are never touched. keepMax is clamped to [1, 100].
func (s *sqlStore) PruneAutoDigestSnapshots(ctx context.Context, prefix string, keepMax int) (int64, error) {
	if strings.TrimSpace(prefix) == "" {
		return 0, fmt.Errorf("auto-digest snapshot prefix must not be empty")
	}
	if keepMax < 1 {
		keepMax = 1
	} else if keepMax > 100 {
		keepMax = 100
	}
	wsID := WorkspaceFromContext(ctx)
	pattern := escapeLikePrefix(prefix) + "%"

	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, created_at
		FROM topology_snapshots
		WHERE workspace_id = ? AND id LIKE ? ESCAPE '\'
		ORDER BY created_at DESC, id DESC
	`), wsID, pattern)
	if err != nil {
		return 0, err
	}
	type snapRef struct {
		id        string
		createdAt time.Time
	}
	var refs []snapRef
	for rows.Next() {
		var id, createdRaw string
		if err := rows.Scan(&id, &createdRaw); err != nil {
			_ = rows.Close()
			return 0, err
		}
		refs = append(refs, snapRef{id: id, createdAt: parseSnapshotTime(createdRaw)})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, err
	}
	_ = rows.Close()

	if len(refs) <= keepMax {
		return 0, nil
	}
	sort.Slice(refs, func(i, j int) bool {
		if !refs[i].createdAt.Equal(refs[j].createdAt) {
			return refs[i].createdAt.After(refs[j].createdAt)
		}
		return refs[i].id > refs[j].id
	})

	var deleted int64
	for _, ref := range refs[keepMax:] {
		res, err := s.db.ExecContext(ctx, s.q(`
			DELETE FROM topology_snapshots
			WHERE workspace_id = ? AND id = ?
		`), wsID, ref.id)
		if err != nil {
			return deleted, err
		}
		n, _ := res.RowsAffected()
		deleted += n
	}
	return deleted, nil
}

func escapeLikePrefix(prefix string) string {
	r := strings.NewReplacer(
		`\`, `\\`,
		`%`, `\%`,
		`_`, `\_`,
	)
	return r.Replace(prefix)
}

// ClaimDigestRun inserts a drift_digest_runs row with status='running'.
// When ScheduleWindow is non-nil and non-empty, the partial unique index prevents duplicate scheduled runs
// for the same (workspace_id, schedule_window), returning (false, nil).
func (s *sqlStore) ClaimDigestRun(ctx context.Context, run domain.DriftDigestRun) (bool, error) {
	if strings.TrimSpace(run.ID) == "" {
		return false, fmt.Errorf("digest run id is required")
	}
	wsID := strings.TrimSpace(run.WorkspaceID)
	if wsID == "" {
		wsID = WorkspaceFromContext(ctx)
	}
	if run.CreatedAt.IsZero() {
		run.CreatedAt = time.Now().UTC()
	}
	var schedWin any
	if run.ScheduleWindow != nil && strings.TrimSpace(*run.ScheduleWindow) != "" {
		schedWin = strings.TrimSpace(*run.ScheduleWindow)
	}
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO drift_digest_runs (
			workspace_id, id, trigger_type, schedule_window,
			from_snapshot_id, to_snapshot_id, has_changes,
			summary_text, status, error_summary, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)
	`),
		wsID,
		run.ID,
		run.TriggerType,
		schedWin,
		run.FromSnapshotID,
		run.ToSnapshotID,
		boolToInt(run.HasChanges),
		run.SummaryText,
		run.ErrorSummary,
		run.CreatedAt.UTC().Format(time.RFC3339),
	)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// CompleteDigestRun updates the outcome of a previously claimed drift digest run in the active workspace.
func (s *sqlStore) CompleteDigestRun(ctx context.Context, id, status, fromSnapID, toSnapID string, hasChanges bool, summaryText, errorSummary string) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`
		UPDATE drift_digest_runs
		SET status = ?, from_snapshot_id = ?, to_snapshot_id = ?,
		    has_changes = ?, summary_text = ?, error_summary = ?
		WHERE workspace_id = ? AND id = ?
	`),
		status,
		fromSnapID,
		toSnapID,
		boolToInt(hasChanges),
		summaryText,
		errorSummary,
		wsID,
		id,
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

// ListDigestRuns returns the most recent digest runs for the active workspace. limit is clamped to [1, 50].
func (s *sqlStore) ListDigestRuns(ctx context.Context, limit int) ([]domain.DriftDigestRun, error) {
	if limit < 1 {
		limit = 1
	} else if limit > 50 {
		limit = 50
	}
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT workspace_id, id, trigger_type, schedule_window,
		       from_snapshot_id, to_snapshot_id, has_changes,
		       summary_text, status, error_summary, created_at
		FROM drift_digest_runs
		WHERE workspace_id = ?
		ORDER BY created_at DESC, id DESC
		LIMIT ?
	`), wsID, limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.DriftDigestRun{}
	for rows.Next() {
		var run domain.DriftDigestRun
		var schedWin sql.NullString
		var hasChangesInt int
		var createdRaw string
		if err := rows.Scan(
			&run.WorkspaceID,
			&run.ID,
			&run.TriggerType,
			&schedWin,
			&run.FromSnapshotID,
			&run.ToSnapshotID,
			&hasChangesInt,
			&run.SummaryText,
			&run.Status,
			&run.ErrorSummary,
			&createdRaw,
		); err != nil {
			return nil, err
		}
		if schedWin.Valid {
			v := schedWin.String
			run.ScheduleWindow = &v
		}
		run.HasChanges = hasChangesInt != 0
		run.CreatedAt, _ = time.Parse(time.RFC3339, createdRaw)
		out = append(out, run)
	}
	return out, rows.Err()
}
