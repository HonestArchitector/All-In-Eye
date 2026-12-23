package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

const sqliteSchemaSQL = `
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
	avg_latency_ms REAL NOT NULL DEFAULT 0,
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
	avg_latency_ms REAL NOT NULL DEFAULT 0,
	throughput TEXT NOT NULL DEFAULT '',
	count INTEGER NOT NULL DEFAULT 1,
	source TEXT NOT NULL,
	PRIMARY KEY (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS snapshots (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	service_id TEXT NOT NULL,
	version TEXT NOT NULL,
	language TEXT NOT NULL DEFAULT '',
	facts_json BLOB NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (workspace_id, service_id)
);

CREATE TABLE IF NOT EXISTS layout_positions (
	workspace_id TEXT NOT NULL DEFAULT 'default',
	node_id TEXT NOT NULL,
	x REAL NOT NULL,
	y REAL NOT NULL,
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
`

// SQLiteStore implements Repository backed by an embedded SQLite database.
type SQLiteStore struct {
	*sqlStore
}

// OpenSQLite opens (or creates) a SQLite database at dbPath and runs schema migrations.
// Pass ":memory:" for ephemeral in-memory testing.
func OpenSQLite(dbPath string) (*SQLiteStore, error) {
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file:") {
		dir := filepath.Dir(dbPath)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("create db directory: %w", err)
			}
		}
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite works best with a single writer connection to avoid SQLITE_BUSY under concurrent OTLP writes.
	db.SetMaxOpenConns(1)

	if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("configure sqlite pragmas: %w", err)
	}
	if err := runMigrations(context.Background(), db, dialectSQLite); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("apply sqlite migrations: %w", err)
	}

	// Additive migrations for pre-Stage-4 SQLite databases (adding workspace_id, share_token, and unique indexes)
	for _, alter := range []string{
		`ALTER TABLE services ADD COLUMN owner TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE services ADD COLUMN health TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE services ADD COLUMN avg_latency_ms REAL NOT NULL DEFAULT 0`,
		`ALTER TABLE services ADD COLUMN throughput TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE edges ADD COLUMN protocol TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE edges ADD COLUMN avg_latency_ms REAL NOT NULL DEFAULT 0`,
		`ALTER TABLE edges ADD COLUMN throughput TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE services ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE containers ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE resources ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE edges ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE snapshots ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE layout_positions ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE drafts ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`ALTER TABLE drafts ADD COLUMN share_token TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE topology_snapshots ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_services_ws_id ON services(workspace_id, id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_containers_ws_id ON containers(workspace_id, id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_resources_ws_id ON resources(workspace_id, id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_ws_id ON edges(workspace_id, id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshots_ws_id ON snapshots(workspace_id, service_id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_layout_ws_id ON layout_positions(workspace_id, node_id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_drafts_ws_id ON drafts(workspace_id, id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_topo_snaps_ws_id ON topology_snapshots(workspace_id, id)`,
	} {
		_, _ = db.Exec(alter)
	}

	st := &SQLiteStore{
		sqlStore: &sqlStore{
			db:      db,
			dialect: dialectSQLite,
		},
	}
	if err := st.ensureDefaultWorkspace(context.Background()); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("seed default workspace: %w", err)
	}
	return st, nil
}
