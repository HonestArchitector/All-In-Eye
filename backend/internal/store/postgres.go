package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	_ "github.com/lib/pq"
)

const postgresSchemaSQL = `
CREATE TABLE IF NOT EXISTS workspaces (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	name TEXT NOT NULL,
	language TEXT NOT NULL DEFAULT '',
	owner TEXT NOT NULL DEFAULT '',
	health TEXT NOT NULL DEFAULT '',
	avg_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
	throughput TEXT NOT NULL DEFAULT '',
	source TEXT NOT NULL,
	has_snapshot INTEGER NOT NULL DEFAULT 0,
	snapshot_version TEXT NOT NULL DEFAULT '',
	last_seen TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS containers (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS resources (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	container_id TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	owner_services_json TEXT NOT NULL DEFAULT '[]',
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS edges (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	from_id TEXT NOT NULL,
	to_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	protocol TEXT NOT NULL DEFAULT '',
	direction TEXT NOT NULL,
	operations_json TEXT NOT NULL DEFAULT '[]',
	avg_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
	throughput TEXT NOT NULL DEFAULT '',
	count BIGINT NOT NULL DEFAULT 1,
	source TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS snapshots (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	service_id TEXT NOT NULL,
	version TEXT NOT NULL,
	language TEXT NOT NULL DEFAULT '',
	facts_json BYTEA NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (workspace_id, service_id)
);

CREATE TABLE IF NOT EXISTS layout_positions (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	node_id TEXT NOT NULL,
	x DOUBLE PRECISION NOT NULL,
	y DOUBLE PRECISION NOT NULL,
	PRIMARY KEY (workspace_id, node_id)
);

CREATE TABLE IF NOT EXISTS drafts (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	name TEXT NOT NULL,
	share_token TEXT NOT NULL DEFAULT '',
	payload_json TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS topology_snapshots (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	id TEXT NOT NULL,
	label TEXT NOT NULL,
	topology_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE INDEX IF NOT EXISTS idx_drafts_share_token ON drafts(share_token);
CREATE INDEX IF NOT EXISTS idx_services_workspace ON services(workspace_id);
CREATE INDEX IF NOT EXISTS idx_edges_workspace ON edges(workspace_id);
CREATE INDEX IF NOT EXISTS idx_resources_container ON resources(workspace_id, container_id);
`

// PostgresStore implements Repository backed by PostgreSQL for multi-tenant Enterprise deployments.
type PostgresStore struct {
	*sqlStore
}

// OpenPostgres connects to PostgreSQL using dsn (e.g. postgres://user:pass@host:5432/atlas?sslmode=disable),
// verifies connectivity, applies the schema, and seeds the default workspace.
func OpenPostgres(dsn string) (*PostgresStore, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, fmt.Errorf("open postgres: %w", err)
	}
	db.SetMaxOpenConns(20)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(30 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}

	st, err := NewPostgresStore(db)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}

// NewPostgresStore wraps an existing PostgreSQL *sql.DB, runs versioned migrations, and seeds the default workspace.
func NewPostgresStore(db *sql.DB) (*PostgresStore, error) {
	if err := runMigrations(context.Background(), db, dialectPostgres); err != nil {
		return nil, fmt.Errorf("apply postgres migrations: %w", err)
	}
	st := &PostgresStore{
		sqlStore: &sqlStore{
			db:      db,
			dialect: dialectPostgres,
		},
	}
	if err := st.ensureDefaultWorkspace(context.Background()); err != nil {
		return nil, fmt.Errorf("seed default workspace: %w", err)
	}
	return st, nil
}
