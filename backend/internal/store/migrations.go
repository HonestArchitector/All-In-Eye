package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

type dbMigration struct {
	version     int
	description string
	sqliteSQL   []string
	postgresSQL []string
}

var schemaMigrations = []dbMigration{
	{
		version:     1,
		description: "initial multi-tenant topology, drafts, and snapshots schema",
		sqliteSQL:   []string{sqliteSchemaSQL},
		postgresSQL: []string{postgresSchemaSQL},
	},
	{
		version:     2,
		description: "api_tokens, audit_events, share_expires_at, and retention indexes",
		sqliteSQL: []string{
			`CREATE TABLE IF NOT EXISTS api_tokens (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				prefix TEXT NOT NULL DEFAULT '',
				token_hash TEXT NOT NULL UNIQUE,
				role TEXT NOT NULL,
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);`,
			`CREATE TABLE IF NOT EXISTS audit_events (
				id TEXT PRIMARY KEY,
				timestamp TEXT NOT NULL,
				workspace_id TEXT NOT NULL DEFAULT 'default',
				actor TEXT NOT NULL,
				auth_method TEXT NOT NULL DEFAULT '',
				role TEXT NOT NULL DEFAULT '',
				action TEXT NOT NULL,
				target TEXT NOT NULL DEFAULT '',
				status INTEGER NOT NULL DEFAULT 200,
				request_id TEXT NOT NULL DEFAULT '',
				remote_ip TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_audit_events_ts ON audit_events(timestamp DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_audit_events_ws ON audit_events(workspace_id, timestamp DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_services_last_seen ON services(last_seen);`,
			`CREATE INDEX IF NOT EXISTS idx_topo_snaps_created ON topology_snapshots(created_at);`,
		},
		postgresSQL: []string{
			`CREATE TABLE IF NOT EXISTS api_tokens (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				prefix TEXT NOT NULL DEFAULT '',
				token_hash TEXT NOT NULL UNIQUE,
				role TEXT NOT NULL,
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);`,
			`CREATE TABLE IF NOT EXISTS audit_events (
				id TEXT PRIMARY KEY,
				timestamp TEXT NOT NULL,
				workspace_id TEXT NOT NULL DEFAULT 'default',
				actor TEXT NOT NULL,
				auth_method TEXT NOT NULL DEFAULT '',
				role TEXT NOT NULL DEFAULT '',
				action TEXT NOT NULL,
				target TEXT NOT NULL DEFAULT '',
				status INTEGER NOT NULL DEFAULT 200,
				request_id TEXT NOT NULL DEFAULT '',
				remote_ip TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_audit_events_ts ON audit_events(timestamp DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_audit_events_ws ON audit_events(workspace_id, timestamp DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_services_last_seen ON services(last_seen);`,
			`CREATE INDEX IF NOT EXISTS idx_topo_snaps_created ON topology_snapshots(created_at);`,
			`ALTER TABLE drafts ADD COLUMN IF NOT EXISTS share_expires_at TEXT NOT NULL DEFAULT '';`,
		},
	},
	{
		version:     3,
		description: "service domains, catalog metadata, and edge RED metrics",
		sqliteSQL: []string{
			`CREATE INDEX IF NOT EXISTS idx_services_ws_id ON services(workspace_id, id);`,
		},
		postgresSQL: []string{
			`ALTER TABLE services ADD COLUMN IF NOT EXISTS domain TEXT NOT NULL DEFAULT '';`,
			`ALTER TABLE services ADD COLUMN IF NOT EXISTS catalog_json TEXT NOT NULL DEFAULT '';`,
			`ALTER TABLE edges ADD COLUMN IF NOT EXISTS error_count BIGINT NOT NULL DEFAULT 0;`,
			`ALTER TABLE edges ADD COLUMN IF NOT EXISTS p95_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0;`,
			`ALTER TABLE edges ADD COLUMN IF NOT EXISTS rps DOUBLE PRECISION NOT NULL DEFAULT 0;`,
		},
	},
	{
		version:     4,
		description: "user_flows and draft_versions collaboration tables",
		sqliteSQL: []string{
			`CREATE TABLE IF NOT EXISTS user_flows (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				payload_json TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE TABLE IF NOT EXISTS draft_versions (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				draft_id TEXT NOT NULL,
				version INTEGER NOT NULL,
				author TEXT NOT NULL DEFAULT '',
				summary TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL DEFAULT 'draft',
				payload_json TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE INDEX IF NOT EXISTS idx_draft_versions_draft ON draft_versions(workspace_id, draft_id, version DESC);`,
		},
		postgresSQL: []string{
			`CREATE TABLE IF NOT EXISTS user_flows (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				payload_json TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE TABLE IF NOT EXISTS draft_versions (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				draft_id TEXT NOT NULL,
				version INTEGER NOT NULL,
				author TEXT NOT NULL DEFAULT '',
				summary TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL DEFAULT 'draft',
				payload_json TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE INDEX IF NOT EXISTS idx_draft_versions_draft ON draft_versions(workspace_id, draft_id, version DESC);`,
		},
	},
	{
		version:     5,
		description: "postgresql row-level security (RLS) policies for multi-tenant workspace isolation",
		sqliteSQL:   []string{`SELECT 1;`},
		postgresSQL: []string{
			`ALTER TABLE services ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE containers ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE resources ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE edges ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE snapshots ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE layout_positions ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE drafts ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE draft_versions ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE user_flows ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE topology_snapshots ENABLE ROW LEVEL SECURITY;`,
			`ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;`,
			`DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['services','containers','resources','edges','snapshots','layout_positions','drafts','draft_versions','user_flows','topology_snapshots','audit_events'] LOOP EXECUTE format('DROP POLICY IF EXISTS workspace_isolation ON %I', t); EXECUTE format('CREATE POLICY workspace_isolation ON %I USING (COALESCE(current_setting(''app.workspace_id'', true), '''') = '''' OR workspace_id = current_setting(''app.workspace_id'', true))', t); END LOOP; END $$;`,
		},
	},
	{
		version:     6,
		description: "manual owner lock flag on services",
		sqliteSQL: []string{
			`ALTER TABLE services ADD COLUMN owner_locked INTEGER NOT NULL DEFAULT 0;`,
		},
		postgresSQL: []string{
			`ALTER TABLE services ADD COLUMN IF NOT EXISTS owner_locked INTEGER NOT NULL DEFAULT 0;`,
		},
	},
	{
		version:     7,
		description: "scrape_targets table for manual + Connect infrastructure sources",
		sqliteSQL: []string{
			`CREATE TABLE IF NOT EXISTS scrape_targets (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				kind TEXT NOT NULL,
				endpoint TEXT NOT NULL DEFAULT '',
				config_json TEXT NOT NULL,
				secret_enc TEXT NOT NULL DEFAULT '',
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				last_run_at TEXT NOT NULL DEFAULT '',
				last_success_at TEXT NOT NULL DEFAULT '',
				last_error TEXT NOT NULL DEFAULT '',
				discovered_resources INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE INDEX IF NOT EXISTS idx_scrape_targets_ws ON scrape_targets(workspace_id, created_at DESC);`,
		},
		postgresSQL: []string{
			`CREATE TABLE IF NOT EXISTS scrape_targets (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				kind TEXT NOT NULL,
				endpoint TEXT NOT NULL DEFAULT '',
				config_json TEXT NOT NULL,
				secret_enc TEXT NOT NULL DEFAULT '',
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				last_run_at TEXT NOT NULL DEFAULT '',
				last_success_at TEXT NOT NULL DEFAULT '',
				last_error TEXT NOT NULL DEFAULT '',
				discovered_resources INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE INDEX IF NOT EXISTS idx_scrape_targets_ws ON scrape_targets(workspace_id, created_at DESC);`,
			`ALTER TABLE scrape_targets ENABLE ROW LEVEL SECURITY;`,
			`DROP POLICY IF EXISTS workspace_isolation ON scrape_targets;`,
			`CREATE POLICY workspace_isolation ON scrape_targets USING (COALESCE(current_setting('app.workspace_id', true), '') = '' OR workspace_id = current_setting('app.workspace_id', true));`,
		},
	},
	{
		version:     8,
		description: "local auth users, sessions, invites (instance-global, no RLS) and drafts.revision",
		sqliteSQL: []string{
			`CREATE TABLE IF NOT EXISTS users (
				id TEXT PRIMARY KEY,
				email TEXT NOT NULL UNIQUE,
				display_name TEXT NOT NULL DEFAULT '',
				password_hash TEXT NOT NULL,
				role TEXT NOT NULL DEFAULT 'viewer',
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				source TEXT NOT NULL DEFAULT 'local',
				external_id TEXT NOT NULL DEFAULT '',
				disabled_at TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				last_login_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE TABLE IF NOT EXISTS user_sessions (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				user_agent TEXT NOT NULL DEFAULT '',
				remote_ip TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);`,
			`CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);`,
			`CREATE TABLE IF NOT EXISTS user_invites (
				id TEXT PRIMARY KEY,
				email TEXT NOT NULL DEFAULT '',
				role TEXT NOT NULL DEFAULT 'viewer',
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				token_hash TEXT NOT NULL UNIQUE,
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				accepted_at TEXT NOT NULL DEFAULT '',
				accepted_by TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`ALTER TABLE drafts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;`,
		},
		postgresSQL: []string{
			`CREATE TABLE IF NOT EXISTS users (
				id TEXT PRIMARY KEY,
				email TEXT NOT NULL UNIQUE,
				display_name TEXT NOT NULL DEFAULT '',
				password_hash TEXT NOT NULL,
				role TEXT NOT NULL DEFAULT 'viewer',
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				source TEXT NOT NULL DEFAULT 'local',
				external_id TEXT NOT NULL DEFAULT '',
				disabled_at TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				last_login_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE TABLE IF NOT EXISTS user_sessions (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				user_agent TEXT NOT NULL DEFAULT '',
				remote_ip TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);`,
			`CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);`,
			`CREATE TABLE IF NOT EXISTS user_invites (
				id TEXT PRIMARY KEY,
				email TEXT NOT NULL DEFAULT '',
				role TEXT NOT NULL DEFAULT 'viewer',
				workspaces_json TEXT NOT NULL DEFAULT '[]',
				token_hash TEXT NOT NULL UNIQUE,
				created_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				accepted_at TEXT NOT NULL DEFAULT '',
				accepted_by TEXT NOT NULL DEFAULT '',
				revoked_at TEXT NOT NULL DEFAULT ''
			);`,
			`ALTER TABLE drafts ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;`,
		},
	},
	{
		version:     9,
		description: "workspace-scoped drift_digest_runs table with partial unique schedule window index",
		sqliteSQL: []string{
			`CREATE TABLE IF NOT EXISTS drift_digest_runs (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				trigger_type TEXT NOT NULL,
				schedule_window TEXT,
				from_snapshot_id TEXT NOT NULL DEFAULT '',
				to_snapshot_id TEXT NOT NULL DEFAULT '',
				has_changes INTEGER NOT NULL DEFAULT 0,
				summary_text TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL,
				error_summary TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE UNIQUE INDEX IF NOT EXISTS idx_drift_digest_runs_sched_win ON drift_digest_runs(workspace_id, schedule_window) WHERE schedule_window IS NOT NULL;`,
			`CREATE INDEX IF NOT EXISTS idx_drift_digest_runs_ws_ts ON drift_digest_runs(workspace_id, created_at DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_drift_digest_runs_ts ON drift_digest_runs(created_at);`,
		},
		postgresSQL: []string{
			`CREATE TABLE IF NOT EXISTS drift_digest_runs (
				workspace_id TEXT NOT NULL DEFAULT 'default',
				id TEXT NOT NULL,
				trigger_type TEXT NOT NULL,
				schedule_window TEXT,
				from_snapshot_id TEXT NOT NULL DEFAULT '',
				to_snapshot_id TEXT NOT NULL DEFAULT '',
				has_changes INTEGER NOT NULL DEFAULT 0,
				summary_text TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL,
				error_summary TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				PRIMARY KEY (workspace_id, id)
			);`,
			`CREATE UNIQUE INDEX IF NOT EXISTS idx_drift_digest_runs_sched_win ON drift_digest_runs(workspace_id, schedule_window) WHERE schedule_window IS NOT NULL;`,
			`CREATE INDEX IF NOT EXISTS idx_drift_digest_runs_ws_ts ON drift_digest_runs(workspace_id, created_at DESC);`,
			`CREATE INDEX IF NOT EXISTS idx_drift_digest_runs_ts ON drift_digest_runs(created_at);`,
			`ALTER TABLE drift_digest_runs ENABLE ROW LEVEL SECURITY;`,
			`DROP POLICY IF EXISTS workspace_isolation ON drift_digest_runs;`,
			`CREATE POLICY workspace_isolation ON drift_digest_runs USING (COALESCE(current_setting('app.workspace_id', true), '') = '' OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (COALESCE(current_setting('app.workspace_id', true), '') = '' OR workspace_id = current_setting('app.workspace_id', true));`,
		},
	},
}

func runMigrations(ctx context.Context, db *sql.DB, dialect sqlDialect) error {
	const createTable = `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			description TEXT NOT NULL,
			applied_at TEXT NOT NULL
		);
	`
	if _, err := db.ExecContext(ctx, createTable); err != nil {
		return fmt.Errorf("create schema_migrations table: %w", err)
	}

	applied := make(map[int]bool)
	rows, err := db.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return fmt.Errorf("read schema_migrations: %w", err)
	}
	for rows.Next() {
		var v int
		if scanErr := rows.Scan(&v); scanErr != nil {
			_ = rows.Close()
			return scanErr
		}
		applied[v] = true
	}
	_ = rows.Close()

	for _, m := range schemaMigrations {
		if applied[m.version] {
			continue
		}
		stmts := m.sqliteSQL
		if dialect == dialectPostgres {
			stmts = m.postgresSQL
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin migration v%d: %w", m.version, err)
		}
		for _, stmt := range stmts {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				_ = tx.Rollback()
				return fmt.Errorf("migration v%d (%s): %w", m.version, m.description, err)
			}
		}
		insertQ := rebindQuery(
			`INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)`,
			dialect,
		)
		if _, err := tx.ExecContext(ctx, insertQ, m.version, m.description, time.Now().UTC().Format(time.RFC3339)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record migration v%d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration v%d: %w", m.version, err)
		}
	}

	// Best-effort additive columns for SQLite (SQLite lacks ADD COLUMN IF NOT EXISTS).
	if dialect == dialectSQLite {
		for _, alter := range []string{
			`ALTER TABLE drafts ADD COLUMN share_expires_at TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE services ADD COLUMN domain TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE services ADD COLUMN owner_locked INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE services ADD COLUMN catalog_json TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE edges ADD COLUMN error_count INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE edges ADD COLUMN p95_latency_ms REAL NOT NULL DEFAULT 0`,
			`ALTER TABLE edges ADD COLUMN rps REAL NOT NULL DEFAULT 0`,
		} {
			_, _ = db.ExecContext(ctx, alter)
		}
	}
	return nil
}
