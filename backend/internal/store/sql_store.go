package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	shareTokenHashPrefix = "sha256:"
	snapshotTimeLayout   = "2006-01-02T15:04:05.000000000Z"
)

func parseSnapshotTime(raw string) time.Time {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UTC()
	}
	return time.Time{}
}

// hashRawShareToken unconditionally hashes a raw share token with SHA-256.
// Passing an already-prefixed hash does NOT bypass hashing (prevents pass-the-hash).
func hashRawShareToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return shareTokenHashPrefix + hex.EncodeToString(sum[:])
}

type sqlDialect int

const (
	dialectSQLite sqlDialect = iota
	dialectPostgres
)

// sqlStore implements Repository over standard database/sql for both SQLite and PostgreSQL.
type sqlStore struct {
	db             *sql.DB
	dialect        sqlDialect
	serviceAliases map[string]string
}

// SetServiceAliases configures canonical service alias mappings applied in ApplyBatch.
func (s *sqlStore) SetServiceAliases(aliases map[string]string) {
	if len(aliases) == 0 {
		s.serviceAliases = nil
		return
	}
	cp := make(map[string]string, len(aliases))
	for k, v := range aliases {
		cp[k] = v
	}
	s.serviceAliases = cp
}

func (s *sqlStore) Close() error {
	return s.db.Close()
}

// rebind converts '?' placeholders into '$1, $2, ...' for PostgreSQL.
func rebindQuery(query string, dialect sqlDialect) string {
	if dialect == dialectSQLite || !strings.Contains(query, "?") {
		return query
	}
	var b strings.Builder
	b.Grow(len(query) + 16)
	idx := 1
	for i := 0; i < len(query); i++ {
		if query[i] == '?' {
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(idx))
			idx++
		} else {
			b.WriteByte(query[i])
		}
	}
	return b.String()
}

func (s *sqlStore) q(query string) string {
	return rebindQuery(query, s.dialect)
}

func (s *sqlStore) ensureDefaultWorkspace(ctx context.Context) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(ctx, s.q(`
		INSERT INTO workspaces (id, name, description, created_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING
	`), domain.DefaultWorkspaceID, "Default", "Primary workspace", now)
	return err
}

func (s *sqlStore) ListWorkspaces(ctx context.Context) ([]domain.Workspace, error) {
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, name, description, created_at
		FROM workspaces
		ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at ASC, id ASC
	`))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.Workspace{}
	for rows.Next() {
		var ws domain.Workspace
		var createdStr string
		if err := rows.Scan(&ws.ID, &ws.Name, &ws.Description, &createdStr); err != nil {
			return nil, err
		}
		if parsed, parseErr := time.Parse(time.RFC3339, createdStr); parseErr == nil {
			ws.CreatedAt = parsed
		}
		out = append(out, ws)
	}
	return out, rows.Err()
}

func (s *sqlStore) CreateWorkspace(ctx context.Context, ws domain.Workspace) error {
	if strings.TrimSpace(ws.ID) == "" || strings.TrimSpace(ws.Name) == "" {
		return fmt.Errorf("workspace id and name are required")
	}
	if ws.CreatedAt.IsZero() {
		ws.CreatedAt = time.Now().UTC()
	}
	var exists int
	err := s.db.QueryRowContext(ctx, s.q(`SELECT COUNT(1) FROM workspaces WHERE id = ?`), ws.ID).Scan(&exists)
	if err != nil {
		return err
	}
	if exists > 0 {
		return ErrConflict
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		INSERT INTO workspaces (id, name, description, created_at)
		VALUES (?, ?, ?, ?)
	`), ws.ID, ws.Name, ws.Description, ws.CreatedAt.UTC().Format(time.RFC3339))
	return err
}

func (s *sqlStore) DeleteWorkspace(ctx context.Context, id string) error {
	if id == domain.DefaultWorkspaceID {
		return fmt.Errorf("cannot delete default workspace")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, table := range []string{
		"edges", "resources", "containers", "services",
		"snapshots", "layout_positions", "drafts", "draft_versions", "user_flows",
		"topology_snapshots", "scrape_targets", "drift_digest_runs",
	} {
		if _, err := tx.ExecContext(ctx, s.q(`DELETE FROM `+table+` WHERE workspace_id = ?`), id); err != nil {
			return err
		}
	}
	res, err := tx.ExecContext(ctx, s.q(`DELETE FROM workspaces WHERE id = ?`), id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

func (s *sqlStore) ApplyBatch(ctx context.Context, batch domain.IngestBatch) error {
	if len(s.serviceAliases) > 0 {
		batch = domain.ApplyServiceAliases(batch, s.serviceAliases)
	}
	wsID := WorkspaceFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	now := time.Now().UTC()

	for _, svc := range batch.Services {
		lastSeen := svc.LastSeen
		if lastSeen.IsZero() {
			lastSeen = now
		}
		catalogJSON := ""
		if svc.Catalog != nil {
			mergedCat := svc.Catalog
			var existingCatJSON string
			scanErr := tx.QueryRowContext(ctx, s.q(`SELECT catalog_json FROM services WHERE workspace_id = ? AND id = ?`), wsID, svc.ID).Scan(&existingCatJSON)
			if scanErr == nil && existingCatJSON != "" {
				var existingCat domain.ServiceCatalog
				if unmarshalErr := json.Unmarshal([]byte(existingCatJSON), &existingCat); unmarshalErr == nil {
					mergedCat = mergeServiceCatalog(&existingCat, svc.Catalog)
				}
			}
			if raw, err := json.Marshal(mergedCat); err == nil {
				catalogJSON = string(raw)
			}
		}
		_, err := tx.ExecContext(ctx, s.q(`
			INSERT INTO services (workspace_id, id, name, language, owner, domain, health, avg_latency_ms, throughput, catalog_json, source, has_snapshot, snapshot_version, last_seen)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(workspace_id, id) DO UPDATE SET
				name = excluded.name,
				language = CASE WHEN excluded.language != '' THEN excluded.language ELSE services.language END,
				owner = CASE WHEN services.owner_locked = 0 AND excluded.owner != '' THEN excluded.owner ELSE services.owner END,
				domain = CASE WHEN excluded.domain != '' THEN excluded.domain ELSE services.domain END,
				health = CASE WHEN excluded.health != '' THEN excluded.health ELSE services.health END,
				avg_latency_ms = CASE WHEN excluded.avg_latency_ms > 0 THEN excluded.avg_latency_ms ELSE services.avg_latency_ms END,
				throughput = CASE WHEN excluded.throughput != '' THEN excluded.throughput ELSE services.throughput END,
				catalog_json = CASE WHEN excluded.catalog_json != '' THEN excluded.catalog_json ELSE services.catalog_json END,
				source = CASE WHEN excluded.source IN ('otlp', 'beyla') THEN excluded.source ELSE services.source END,
				last_seen = excluded.last_seen
		`), wsID, svc.ID, svc.Name, svc.Language, svc.Owner, svc.Domain, svc.Health, svc.AvgLatencyMs, svc.Throughput, catalogJSON, string(svc.Source), boolToInt(svc.HasSnapshot), svc.SnapshotVersion, lastSeen.Format(time.RFC3339))
		if err != nil {
			return fmt.Errorf("upsert service %s: %w", svc.ID, err)
		}
	}

	for _, c := range batch.Containers {
		_, err := tx.ExecContext(ctx, s.q(`
			INSERT INTO containers (workspace_id, id, name, kind)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(workspace_id, id) DO UPDATE SET
				name = excluded.name,
				kind = excluded.kind
		`), wsID, c.ID, c.Name, string(c.Kind))
		if err != nil {
			return fmt.Errorf("upsert container %s: %w", c.ID, err)
		}
	}

	for _, r := range batch.Resources {
		existingOwners, err := s.readJSONList(ctx, tx, `SELECT owner_services_json FROM resources WHERE workspace_id = ? AND id = ?`, wsID, r.ID)
		if err != nil {
			return fmt.Errorf("read resource %s: %w", r.ID, err)
		}
		mergedOwners := mergeUniqueSorted(existingOwners, r.OwnerServices)
		ownersJSON, _ := json.Marshal(mergedOwners)

		_, err = tx.ExecContext(ctx, s.q(`
			INSERT INTO resources (workspace_id, id, container_id, name, kind, owner_services_json)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(workspace_id, id) DO UPDATE SET
				name = excluded.name,
				kind = excluded.kind,
				owner_services_json = excluded.owner_services_json
		`), wsID, r.ID, r.ContainerID, r.Name, string(r.Kind), string(ownersJSON))
		if err != nil {
			return fmt.Errorf("upsert resource %s: %w", r.ID, err)
		}
	}

	for _, e := range batch.Edges {
		if err := s.upsertEdge(ctx, tx, wsID, e); err != nil {
			return fmt.Errorf("upsert edge %s: %w", e.ID, err)
		}
	}

	return tx.Commit()
}

func (s *sqlStore) UpdateServiceOwner(ctx context.Context, serviceID, owner string, locked bool) (domain.Service, error) {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`
		UPDATE services
		SET owner = ?, owner_locked = ?
		WHERE workspace_id = ? AND id = ?
	`), owner, boolToInt(locked), wsID, serviceID)
	if err != nil {
		return domain.Service{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return domain.Service{}, err
	}
	if affected == 0 {
		return domain.Service{}, ErrNotFound
	}
	row := s.db.QueryRowContext(ctx, s.q(`
		SELECT id, name, language, owner, owner_locked, domain, health, avg_latency_ms, throughput, catalog_json, source, has_snapshot, snapshot_version, last_seen
		FROM services
		WHERE workspace_id = ? AND id = ?
	`), wsID, serviceID)
	svc, err := scanServiceRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Service{}, ErrNotFound
	}
	return svc, err
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanServiceRow(row rowScanner) (domain.Service, error) {
	var svc domain.Service
	var src, lastSeenStr, catalogJSON string
	var hasSnap, ownerLocked int
	if err := row.Scan(&svc.ID, &svc.Name, &svc.Language, &svc.Owner, &ownerLocked, &svc.Domain, &svc.Health, &svc.AvgLatencyMs, &svc.Throughput, &catalogJSON, &src, &hasSnap, &svc.SnapshotVersion, &lastSeenStr); err != nil {
		return domain.Service{}, err
	}
	if catalogJSON != "" {
		var cat domain.ServiceCatalog
		if err := json.Unmarshal([]byte(catalogJSON), &cat); err == nil {
			svc.Catalog = &cat
		}
	}
	svc.OwnerLocked = ownerLocked != 0
	svc.Source = domain.Source(src)
	svc.HasSnapshot = hasSnap != 0
	if parsed, parseErr := time.Parse(time.RFC3339, lastSeenStr); parseErr == nil {
		svc.LastSeen = parsed
	}
	return svc, nil
}

func (s *sqlStore) upsertEdge(ctx context.Context, tx *sql.Tx, wsID string, e domain.Edge) error {
	var existingDir, existingOpsJSON, existingSource, existingProtocol, existingThroughput string
	var existingCount, existingErrors int64
	var existingLatency, existingP95, existingRPS float64
	err := tx.QueryRowContext(ctx, s.q(`
		SELECT direction, operations_json, count, source, protocol, avg_latency_ms, throughput, error_count, p95_latency_ms, rps
		FROM edges WHERE workspace_id = ? AND id = ?
	`), wsID, e.ID).Scan(&existingDir, &existingOpsJSON, &existingCount, &existingSource, &existingProtocol, &existingLatency, &existingThroughput, &existingErrors, &existingP95, &existingRPS)

	count := e.Count
	if count <= 0 {
		count = 1
	}

	if errors.Is(err, sql.ErrNoRows) {
		ops := mergeUniqueSorted(nil, e.Operations)
		opsJSON, _ := json.Marshal(ops)
		_, execErr := tx.ExecContext(ctx, s.q(`
			INSERT INTO edges (workspace_id, id, from_id, to_id, kind, protocol, direction, operations_json, avg_latency_ms, p95_latency_ms, error_count, rps, throughput, count, source)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`), wsID, e.ID, e.From, e.To, string(e.Kind), e.Protocol, string(e.Direction), string(opsJSON), e.AvgLatencyMs, e.P95LatencyMs, e.ErrorCount, e.RPS, e.Throughput, count, string(e.Source))
		return execErr
	}
	if err != nil {
		return err
	}

	var existingOps []string
	_ = json.Unmarshal([]byte(existingOpsJSON), &existingOps)
	mergedOps := mergeUniqueSorted(existingOps, e.Operations)
	opsJSON, _ := json.Marshal(mergedOps)

	mergedDir := mergeDirection(domain.EdgeDirection(existingDir), e.Direction)
	mergedSource := existingSource
	if e.Source == domain.SourceOTLP || e.Source == domain.SourceBeyla {
		mergedSource = string(e.Source)
	}
	mergedProtocol := existingProtocol
	if e.Protocol != "" {
		mergedProtocol = e.Protocol
	}
	mergedLatency := existingLatency
	if e.AvgLatencyMs > 0 {
		mergedLatency = e.AvgLatencyMs
	}
	mergedP95 := existingP95
	if e.P95LatencyMs > mergedP95 {
		mergedP95 = e.P95LatencyMs
	}
	mergedRPS := existingRPS
	if e.RPS > 0 {
		mergedRPS = e.RPS
	}
	mergedThroughput := existingThroughput
	if e.Throughput != "" {
		mergedThroughput = e.Throughput
	}

	_, execErr := tx.ExecContext(ctx, s.q(`
		UPDATE edges
		SET direction = ?, operations_json = ?, count = ?, source = ?, protocol = ?, avg_latency_ms = ?, p95_latency_ms = ?, error_count = ?, rps = ?, throughput = ?
		WHERE workspace_id = ? AND id = ?
	`), string(mergedDir), string(opsJSON), existingCount+count, mergedSource, mergedProtocol, mergedLatency, mergedP95, existingErrors+e.ErrorCount, mergedRPS, mergedThroughput, wsID, e.ID)
	return execErr
}

func (s *sqlStore) GetTopology(ctx context.Context) (domain.Topology, error) {
	wsID := WorkspaceFromContext(ctx)
	topo := domain.Topology{
		SchemaVersion: domain.SchemaVersion,
		Services:      []domain.Service{},
		Containers:    []domain.Container{},
		Edges:         []domain.Edge{},
	}

	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, name, language, owner, owner_locked, domain, health, avg_latency_ms, throughput, catalog_json, source, has_snapshot, snapshot_version, last_seen
		FROM services
		WHERE workspace_id = ?
		ORDER BY id ASC
	`), wsID)
	if err != nil {
		return topo, err
	}
	for rows.Next() {
		svc, scanErr := scanServiceRow(rows)
		if scanErr != nil {
			_ = rows.Close()
			return topo, scanErr
		}
		topo.Services = append(topo.Services, svc)
	}
	_ = rows.Close()

	containerIdx := make(map[string]int)
	cRows, err := s.db.QueryContext(ctx, s.q(`SELECT id, name, kind FROM containers WHERE workspace_id = ? ORDER BY id ASC`), wsID)
	if err != nil {
		return topo, err
	}
	for cRows.Next() {
		var c domain.Container
		var kind string
		if err := cRows.Scan(&c.ID, &c.Name, &kind); err != nil {
			_ = cRows.Close()
			return topo, err
		}
		c.Kind = domain.ContainerKind(kind)
		c.Resources = []domain.Resource{}
		containerIdx[c.ID] = len(topo.Containers)
		topo.Containers = append(topo.Containers, c)
	}
	_ = cRows.Close()

	rRows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, container_id, name, kind, owner_services_json
		FROM resources
		WHERE workspace_id = ?
		ORDER BY id ASC
	`), wsID)
	if err != nil {
		return topo, err
	}
	for rRows.Next() {
		var r domain.Resource
		var kind, ownersJSON string
		if err := rRows.Scan(&r.ID, &r.ContainerID, &r.Name, &kind, &ownersJSON); err != nil {
			_ = rRows.Close()
			return topo, err
		}
		r.Kind = domain.ResourceKind(kind)
		_ = json.Unmarshal([]byte(ownersJSON), &r.OwnerServices)
		if idx, ok := containerIdx[r.ContainerID]; ok {
			topo.Containers[idx].Resources = append(topo.Containers[idx].Resources, r)
		}
	}
	_ = rRows.Close()

	eRows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, from_id, to_id, kind, protocol, direction, operations_json, avg_latency_ms, p95_latency_ms, error_count, rps, throughput, count, source
		FROM edges
		WHERE workspace_id = ?
		ORDER BY id ASC
	`), wsID)
	if err != nil {
		return topo, err
	}
	for eRows.Next() {
		var e domain.Edge
		var kind, dir, opsJSON, src string
		if err := eRows.Scan(&e.ID, &e.From, &e.To, &kind, &e.Protocol, &dir, &opsJSON, &e.AvgLatencyMs, &e.P95LatencyMs, &e.ErrorCount, &e.RPS, &e.Throughput, &e.Count, &src); err != nil {
			_ = eRows.Close()
			return topo, err
		}
		e.Kind = domain.EdgeKind(kind)
		e.Direction = domain.EdgeDirection(dir)
		e.Source = domain.Source(src)
		if e.Count > 0 && e.ErrorCount > 0 {
			e.ErrorRate = math.Round((float64(e.ErrorCount)/float64(e.Count))*10000) / 100
		}
		_ = json.Unmarshal([]byte(opsJSON), &e.Operations)
		topo.Edges = append(topo.Edges, e)
	}
	_ = eRows.Close()

	return topo, nil
}

func (s *sqlStore) ResetTopology(ctx context.Context) error {
	wsID := WorkspaceFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, table := range []string{"edges", "resources", "containers", "services", "snapshots", "layout_positions"} {
		if _, err := tx.ExecContext(ctx, s.q(`DELETE FROM `+table+` WHERE workspace_id = ?`), wsID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *sqlStore) SaveSnapshot(ctx context.Context, snap domain.ServiceSnapshot) error {
	wsID := WorkspaceFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	updatedAt := snap.UpdatedAt
	if updatedAt.IsZero() {
		updatedAt = time.Now().UTC()
	}

	_, err = tx.ExecContext(ctx, s.q(`
		INSERT INTO snapshots (workspace_id, service_id, version, language, facts_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id, service_id) DO UPDATE SET
			version = excluded.version,
			language = excluded.language,
			facts_json = excluded.facts_json,
			updated_at = excluded.updated_at
	`), wsID, snap.ServiceID, snap.Version, snap.Language, snap.FactsJSON, updatedAt.Format(time.RFC3339))
	if err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, s.q(`
		INSERT INTO services (workspace_id, id, name, language, source, has_snapshot, snapshot_version, last_seen)
		VALUES (?, ?, ?, ?, 'snapshot', 1, ?, ?)
		ON CONFLICT(workspace_id, id) DO UPDATE SET
			has_snapshot = 1,
			snapshot_version = excluded.snapshot_version,
			language = CASE WHEN excluded.language != '' THEN excluded.language ELSE services.language END
	`), wsID, snap.ServiceID, snap.ServiceID, snap.Language, snap.Version, updatedAt.Format(time.RFC3339))
	if err != nil {
		return err
	}

	return tx.Commit()
}

func (s *sqlStore) GetSnapshot(ctx context.Context, serviceID string) (domain.ServiceSnapshot, error) {
	wsID := WorkspaceFromContext(ctx)
	var snap domain.ServiceSnapshot
	var updatedStr string
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT service_id, version, language, facts_json, updated_at
		FROM snapshots WHERE workspace_id = ? AND service_id = ?
	`), wsID, serviceID).Scan(&snap.ServiceID, &snap.Version, &snap.Language, &snap.FactsJSON, &updatedStr)
	if errors.Is(err, sql.ErrNoRows) {
		return snap, ErrNotFound
	}
	if err != nil {
		return snap, err
	}
	if parsed, parseErr := time.Parse(time.RFC3339, updatedStr); parseErr == nil {
		snap.UpdatedAt = parsed
	}
	return snap, nil
}

func (s *sqlStore) ListSnapshots(ctx context.Context) ([]domain.ServiceSnapshot, error) {
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT service_id, version, language, facts_json, updated_at
		FROM snapshots WHERE workspace_id = ? ORDER BY service_id
	`), wsID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]domain.ServiceSnapshot, 0)
	for rows.Next() {
		var snap domain.ServiceSnapshot
		var updatedStr string
		if err := rows.Scan(&snap.ServiceID, &snap.Version, &snap.Language, &snap.FactsJSON, &updatedStr); err != nil {
			return nil, err
		}
		if parsed, parseErr := time.Parse(time.RFC3339, updatedStr); parseErr == nil {
			snap.UpdatedAt = parsed
		}
		out = append(out, snap)
	}
	return out, rows.Err()
}

func (s *sqlStore) GetLayout(ctx context.Context) (map[string]domain.NodePosition, error) {
	wsID := WorkspaceFromContext(ctx)
	positions := make(map[string]domain.NodePosition)
	rows, err := s.db.QueryContext(ctx, s.q(`SELECT node_id, x, y FROM layout_positions WHERE workspace_id = ?`), wsID)
	if err != nil {
		return positions, err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var id string
		var pos domain.NodePosition
		if err := rows.Scan(&id, &pos.X, &pos.Y); err != nil {
			return positions, err
		}
		positions[id] = pos
	}
	return positions, nil
}

func (s *sqlStore) SaveLayout(ctx context.Context, positions map[string]domain.NodePosition) error {
	wsID := WorkspaceFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for id, pos := range positions {
		_, err := tx.ExecContext(ctx, s.q(`
			INSERT INTO layout_positions (workspace_id, node_id, x, y) VALUES (?, ?, ?, ?)
			ON CONFLICT(workspace_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y
		`), wsID, id, pos.X, pos.Y)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *sqlStore) ListDrafts(ctx context.Context) ([]domain.DraftOverlay, error) {
	wsID := WorkspaceFromContext(ctx)
	drafts := []domain.DraftOverlay{}
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT payload_json, share_token, revision
		FROM drafts
		WHERE workspace_id = ?
		ORDER BY updated_at DESC, id ASC
	`), wsID)
	if err != nil {
		return drafts, err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var raw, shareToken string
		var rev int
		if err := rows.Scan(&raw, &shareToken, &rev); err != nil {
			return drafts, err
		}
		var d domain.DraftOverlay
		if err := json.Unmarshal([]byte(raw), &d); err == nil {
			d.IsShared = strings.TrimSpace(shareToken) != ""
			d.ShareToken = ""
			if rev <= 0 {
				rev = 1
			}
			d.Revision = rev
			drafts = append(drafts, d)
		}
	}
	return drafts, nil
}

func (s *sqlStore) GetDraft(ctx context.Context, id string) (domain.DraftOverlay, error) {
	wsID := WorkspaceFromContext(ctx)
	var raw, shareToken string
	var rev int
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT payload_json, share_token, revision
		FROM drafts
		WHERE workspace_id = ? AND id = ?
	`), wsID, id).Scan(&raw, &shareToken, &rev)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DraftOverlay{}, ErrNotFound
	}
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	var d domain.DraftOverlay
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		return domain.DraftOverlay{}, err
	}
	d.IsShared = strings.TrimSpace(shareToken) != ""
	d.ShareToken = ""
	if rev <= 0 {
		rev = 1
	}
	d.Revision = rev
	return d, nil
}

func (s *sqlStore) SaveDraft(ctx context.Context, draft domain.DraftOverlay) error {
	_, err := s.SaveDraftChecked(ctx, draft)
	return err
}

func (s *sqlStore) SaveDraftChecked(ctx context.Context, draft domain.DraftOverlay) (domain.DraftOverlay, error) {
	wsID := WorkspaceFromContext(ctx)
	if draft.UpdatedAt.IsZero() {
		draft.UpdatedAt = time.Now().UTC()
	}
	if draft.RemovedEdges == nil {
		draft.RemovedEdges = []string{}
	}
	if draft.AddedNodes == nil {
		draft.AddedNodes = []domain.DraftNode{}
	}
	if draft.AddedEdges == nil {
		draft.AddedEdges = []domain.DraftEdge{}
	}
	if draft.Notes == nil {
		draft.Notes = []domain.DraftNote{}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var existingRev int
	var existingShareToken, existingPayload string
	selectQuery := `
		SELECT revision, share_token, payload_json FROM drafts WHERE workspace_id = ? AND id = ?
	`
	if s.dialect == dialectPostgres {
		selectQuery += ` FOR UPDATE`
	}
	scanErr := tx.QueryRowContext(ctx, s.q(selectQuery), wsID, draft.ID).Scan(&existingRev, &existingShareToken, &existingPayload)

	// Never persist plaintext share tokens inside payload_json.
	draft.ShareToken = ""
	draft.IsShared = false

	if errors.Is(scanErr, sql.ErrNoRows) {
		draft.Revision = 1
		payload, err := json.Marshal(draft)
		if err != nil {
			return domain.DraftOverlay{}, err
		}
		if _, err := tx.ExecContext(ctx, s.q(`
			INSERT INTO drafts (workspace_id, id, name, share_token, payload_json, updated_at, revision)
			VALUES (?, ?, ?, '', ?, ?, 1)
		`), wsID, draft.ID, draft.Name, string(payload), draft.UpdatedAt.Format(time.RFC3339)); err != nil {
			if isUniqueConstraintErr(err) {
				return domain.DraftOverlay{}, ErrRevisionConflict
			}
			return domain.DraftOverlay{}, err
		}
		if err := tx.Commit(); err != nil {
			return domain.DraftOverlay{}, err
		}
		return draft, nil
	}
	if scanErr != nil {
		return domain.DraftOverlay{}, scanErr
	}

	if existingRev <= 0 {
		existingRev = 1
	}
	if draft.Revision == 0 || draft.Revision != existingRev {
		return domain.DraftOverlay{}, ErrRevisionConflict
	}

	var existingDraft domain.DraftOverlay
	if err := json.Unmarshal([]byte(existingPayload), &existingDraft); err != nil {
		return domain.DraftOverlay{}, err
	}
	// Preserve existing comments so PUT /api/drafts/{id} cannot clobber concurrent
	// comments or bypass handleAddDraftComment validation.
	draft.Comments = existingDraft.Comments

	nextRev := existingRev + 1
	draft.Revision = nextRev
	payload, err := json.Marshal(draft)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	res, err := tx.ExecContext(ctx, s.q(`
		UPDATE drafts
		SET name = ?, payload_json = ?, updated_at = ?, revision = ?
		WHERE workspace_id = ? AND id = ? AND revision = ?
	`), draft.Name, string(payload), draft.UpdatedAt.Format(time.RFC3339), nextRev, wsID, draft.ID, existingRev)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil || affected != 1 {
		return domain.DraftOverlay{}, ErrRevisionConflict
	}
	if err := tx.Commit(); err != nil {
		return domain.DraftOverlay{}, err
	}
	draft.IsShared = strings.TrimSpace(existingShareToken) != ""
	draft.ShareToken = ""
	return draft, nil
}

// UpdateDraftComments mutates only the comments slice of a draft without incrementing its revision.
func (s *sqlStore) UpdateDraftComments(ctx context.Context, draftID string, mutate func([]domain.BoardComment) ([]domain.BoardComment, error)) (domain.DraftOverlay, error) {
	wsID := WorkspaceFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var raw, shareToken string
	var rev int
	selectQuery := `
		SELECT payload_json, share_token, revision
		FROM drafts
		WHERE workspace_id = ? AND id = ?
	`
	if s.dialect == dialectPostgres {
		selectQuery += ` FOR UPDATE`
	}
	err = tx.QueryRowContext(ctx, s.q(selectQuery), wsID, draftID).Scan(&raw, &shareToken, &rev)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DraftOverlay{}, ErrNotFound
	}
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	var draft domain.DraftOverlay
	if err := json.Unmarshal([]byte(raw), &draft); err != nil {
		return domain.DraftOverlay{}, err
	}
	if rev <= 0 {
		rev = 1
	}

	updatedComments, err := mutate(draft.Comments)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	draft.Comments = updatedComments
	draft.Revision = rev
	draft.UpdatedAt = time.Now().UTC()
	draft.ShareToken = ""
	draft.IsShared = false

	payload, err := json.Marshal(draft)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	if _, err := tx.ExecContext(ctx, s.q(`
		UPDATE drafts
		SET payload_json = ?, updated_at = ?
		WHERE workspace_id = ? AND id = ?
	`), string(payload), draft.UpdatedAt.Format(time.RFC3339), wsID, draftID); err != nil {
		return domain.DraftOverlay{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.DraftOverlay{}, err
	}
	draft.IsShared = strings.TrimSpace(shareToken) != ""
	draft.ShareToken = ""
	return draft, nil
}

func (s *sqlStore) DeleteDraft(ctx context.Context, id string) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`DELETE FROM drafts WHERE workspace_id = ? AND id = ?`), wsID, id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *sqlStore) SetDraftShareToken(ctx context.Context, draftID, shareToken string) (domain.DraftOverlay, error) {
	return s.SetDraftShare(ctx, draftID, shareToken, nil)
}

func (s *sqlStore) SetDraftShare(ctx context.Context, draftID, shareToken string, expiresAt *time.Time) (domain.DraftOverlay, error) {
	wsID := WorkspaceFromContext(ctx)
	draft, err := s.GetDraft(ctx, draftID)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	storedToken := ""
	if strings.TrimSpace(shareToken) != "" {
		storedToken = hashRawShareToken(shareToken)
		draft.ShareExpiresAt = expiresAt
	} else {
		draft.ShareExpiresAt = nil
	}
	// Never persist share token or derived flag inside payload_json.
	draft.ShareToken = ""
	draft.IsShared = false
	payload, err := json.Marshal(draft)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	expiresStr := ""
	if draft.ShareExpiresAt != nil && !draft.ShareExpiresAt.IsZero() {
		expiresStr = draft.ShareExpiresAt.UTC().Format(time.RFC3339)
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		UPDATE drafts
		SET share_token = ?, share_expires_at = ?, payload_json = ?
		WHERE workspace_id = ? AND id = ?
	`), storedToken, expiresStr, string(payload), wsID, draftID)
	if err != nil {
		return domain.DraftOverlay{}, err
	}
	draft.IsShared = storedToken != ""
	draft.ShareToken = ""
	return draft, nil
}

func (s *sqlStore) GetSharedDraft(ctx context.Context, shareToken string) (domain.SharedDraftView, error) {
	rawToken := strings.TrimSpace(shareToken)
	if rawToken == "" {
		return domain.SharedDraftView{}, ErrNotFound
	}
	hashed := hashRawShareToken(rawToken)
	var wsID, raw, expiresRaw string
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT workspace_id, payload_json, share_expires_at
		FROM drafts
		WHERE share_token = ?
	`), hashed).Scan(&wsID, &raw, &expiresRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.SharedDraftView{}, ErrNotFound
	}
	if err != nil {
		return domain.SharedDraftView{}, err
	}
	if expiresRaw != "" {
		if exp, parseErr := time.Parse(time.RFC3339, expiresRaw); parseErr == nil && time.Now().UTC().After(exp) {
			return domain.SharedDraftView{}, ErrNotFound
		}
	}
	var draft domain.DraftOverlay
	if err := json.Unmarshal([]byte(raw), &draft); err != nil {
		return domain.SharedDraftView{}, err
	}
	if draft.ShareExpiresAt != nil && !draft.ShareExpiresAt.IsZero() && time.Now().UTC().After(*draft.ShareExpiresAt) {
		return domain.SharedDraftView{}, ErrNotFound
	}
	draft.IsShared = true
	draft.ShareToken = ""

	wsName := wsID
	_ = s.db.QueryRowContext(ctx, s.q(`SELECT name FROM workspaces WHERE id = ?`), wsID).Scan(&wsName)

	var topo domain.Topology
	if draft.Mode == "blank" {
		topo = domain.Topology{
			SchemaVersion: domain.SchemaVersion,
			Services:      []domain.Service{},
			Containers:    []domain.Container{},
			Edges:         []domain.Edge{},
		}
	} else {
		topo, err = s.GetTopology(WithWorkspace(ctx, wsID))
		if err != nil {
			return domain.SharedDraftView{}, err
		}
		for i := range topo.Services {
			topo.Services[i].Catalog = nil
			topo.Services[i].HasSnapshot = false
			topo.Services[i].SnapshotVersion = ""
		}
	}
	return domain.SharedDraftView{
		WorkspaceID:   wsID,
		WorkspaceName: wsName,
		Draft:         draft,
		Topology:      topo,
	}, nil
}

func (s *sqlStore) SaveTopologySnapshot(ctx context.Context, snap domain.TopologySnapshot) error {
	wsID := WorkspaceFromContext(ctx)
	if snap.CreatedAt.IsZero() {
		snap.CreatedAt = time.Now().UTC()
	}
	raw, err := json.Marshal(snap.Topology)
	if err != nil {
		return fmt.Errorf("marshal topology snapshot: %w", err)
	}
	_, err = s.db.ExecContext(ctx, s.q(`
		INSERT INTO topology_snapshots (workspace_id, id, label, topology_json, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id, id) DO UPDATE SET
			label = excluded.label,
			topology_json = excluded.topology_json,
			created_at = excluded.created_at
	`), wsID, snap.ID, snap.Label, string(raw), snap.CreatedAt.UTC().Format(snapshotTimeLayout))
	return err
}

func (s *sqlStore) ListTopologySnapshots(ctx context.Context) ([]domain.TopologySnapshotMeta, error) {
	wsID := WorkspaceFromContext(ctx)
	rows, err := s.db.QueryContext(ctx, s.q(`
		SELECT id, label, topology_json, created_at
		FROM topology_snapshots
		WHERE workspace_id = ?
		ORDER BY created_at DESC, id DESC
	`), wsID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.TopologySnapshotMeta{}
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
		out = append(out, domain.BuildSnapshotMeta(id, label, createdAt, topo))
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

func (s *sqlStore) GetTopologySnapshot(ctx context.Context, id string) (domain.TopologySnapshot, error) {
	wsID := WorkspaceFromContext(ctx)
	var label, raw, createdRaw string
	err := s.db.QueryRowContext(ctx, s.q(`
		SELECT label, topology_json, created_at
		FROM topology_snapshots
		WHERE workspace_id = ? AND id = ?
	`), wsID, id).Scan(&label, &raw, &createdRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TopologySnapshot{}, ErrNotFound
	}
	if err != nil {
		return domain.TopologySnapshot{}, err
	}
	var topo domain.Topology
	if err := json.Unmarshal([]byte(raw), &topo); err != nil {
		return domain.TopologySnapshot{}, fmt.Errorf("unmarshal topology snapshot: %w", err)
	}
	createdAt := parseSnapshotTime(createdRaw)
	return domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta(id, label, createdAt, topo),
		Topology:             topo,
	}, nil
}

func (s *sqlStore) DeleteTopologySnapshot(ctx context.Context, id string) error {
	wsID := WorkspaceFromContext(ctx)
	res, err := s.db.ExecContext(ctx, s.q(`DELETE FROM topology_snapshots WHERE workspace_id = ? AND id = ?`), wsID, id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *sqlStore) readJSONList(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]string, error) {
	var raw string
	err := tx.QueryRowContext(ctx, s.q(query), args...).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var list []string
	_ = json.Unmarshal([]byte(raw), &list)
	return list, nil
}

func mergeServiceCatalog(existing, incoming *domain.ServiceCatalog) *domain.ServiceCatalog {
	if existing == nil {
		return incoming
	}
	if incoming == nil {
		return existing
	}
	merged := *existing
	if incoming.Description != "" {
		merged.Description = incoming.Description
	}
	if incoming.Tier != "" {
		merged.Tier = incoming.Tier
	}
	if incoming.RepoURL != "" {
		merged.RepoURL = incoming.RepoURL
	}
	if incoming.RunbookURL != "" {
		merged.RunbookURL = incoming.RunbookURL
	}
	if incoming.DashboardURL != "" {
		merged.DashboardURL = incoming.DashboardURL
	}
	if incoming.OnCall != "" {
		merged.OnCall = incoming.OnCall
	}
	return &merged
}

func mergeUniqueSorted(a, b []string) []string {
	set := make(map[string]struct{}, len(a)+len(b))
	for _, v := range a {
		if v != "" {
			set[v] = struct{}{}
		}
	}
	for _, v := range b {
		if v != "" {
			set[v] = struct{}{}
		}
	}
	out := make([]string, 0, len(set))
	for v := range set {
		out = append(out, v)
	}
	sort.Strings(out)
	return out
}

func mergeDirection(a, b domain.EdgeDirection) domain.EdgeDirection {
	if a == b {
		return a
	}
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	return domain.DirectionBoth
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
