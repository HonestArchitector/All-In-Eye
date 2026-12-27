package ingest

import "testing"

func TestNormalizeRedisKey(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"a-service-cache:12345", "a-service-cache:*"},
		{"GET a-service-cache:98765", "a-service-cache:*"},
		{"SETEX user:550e8400-e29b-41d4-a716-446655440000:profile", "user:*"},
		{"session/42/token", "session/*"},
		{"", "default-cache"},
	}

	for _, tc := range cases {
		got := NormalizeRedisKey(tc.raw)
		if got != tc.want {
			t.Errorf("NormalizeRedisKey(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestExtractSQLTable(t *testing.T) {
	cases := []struct {
		sql  string
		want string
	}{
		{`SELECT id, payload FROM public.transaction_outbox WHERE status = 'NEW'`, "transaction_outbox"},
		{`INSERT INTO "transaction_inbox" (id) VALUES ($1)`, "transaction_inbox"},
		{`UPDATE orders SET state = 'PAID' WHERE id = 1`, "orders"},
		{`PING`, ""},
	}
	for _, tc := range cases {
		got := ExtractSQLTable(tc.sql)
		if got != tc.want {
			t.Errorf("ExtractSQLTable(%q) = %q, want %q", tc.sql, got, tc.want)
		}
	}
}

func TestNormalizeHTTPRoute(t *testing.T) {
	got := NormalizeHTTPRoute("/api/v1/orders/42/items/550e8400-e29b-41d4-a716-446655440000?expand=true")
	want := "/api/v1/orders/:id/items/:id"
	if got != want {
		t.Fatalf("NormalizeHTTPRoute = %q, want %q", got, want)
	}
}

func TestExtractSQLTables(t *testing.T) {
	cases := []struct {
		name string
		sql  string
		want []string
	}{
		{
			name: "multi-table JOIN",
			sql:  `SELECT o.id FROM public.orders o JOIN auth.users u ON o.user_id = u.id LEFT JOIN billing.invoices i ON i.order_id = o.id`,
			want: []string{"orders", "auth.users", "billing.invoices"},
		},
		{
			name: "INSERT SELECT",
			sql:  `INSERT INTO audit_log (order_id) SELECT id FROM orders WHERE status = 'DONE'`,
			want: []string{"audit_log", "orders"},
		},
		{
			name: "CTE skipped",
			sql:  `WITH recent AS (SELECT * FROM orders WHERE created_at > now()), totals AS (SELECT id FROM recent) SELECT * FROM totals JOIN customers ON totals.id = customers.id`,
			want: []string{"orders", "customers"},
		},
		{
			name: "quoted schema and table",
			sql:  `UPDATE "auth"."users" SET active = true WHERE id = 1`,
			want: []string{"auth.users"},
		},
		{
			name: "catalog.schema.table keeps schema.table",
			sql:  `SELECT * FROM analytics.public.orders`,
			want: []string{"orders"},
		},
		{
			name: "non-public schema preserved",
			sql:  `SELECT * FROM warehouse.billing.ledger_entries`,
			want: []string{"billing.ledger_entries"},
		},
		{
			name: "noise keyword ignored",
			sql:  `SELECT * FROM unnest($1::int[])`,
			want: nil,
		},
	}

	for _, tc := range cases {
		got := ExtractSQLTables(tc.sql)
		if len(got) != len(tc.want) {
			t.Errorf("%s: ExtractSQLTables(%q) = %v, want %v", tc.name, tc.sql, got, tc.want)
			continue
		}
		for i := range tc.want {
			if got[i] != tc.want[i] {
				t.Errorf("%s: ExtractSQLTables(%q)[%d] = %q, want %q", tc.name, tc.sql, i, got[i], tc.want[i])
			}
		}
	}
}

func TestExtractSQLStatementVerb(t *testing.T) {
	cases := []struct {
		sql  string
		want string
	}{
		{`SELECT * FROM orders`, "SELECT"},
		{`INSERT INTO audit_log SELECT id FROM orders`, "INSERT"},
		{`WITH cte AS (SELECT id FROM orders) DELETE FROM orders USING cte WHERE orders.id = cte.id`, "DELETE"},
		{`WITH a AS (SELECT 1), b AS (SELECT 2) UPDATE users SET flag = 1`, "UPDATE"},
		{`PING`, ""},
	}
	for _, tc := range cases {
		if got := ExtractSQLStatementVerb(tc.sql); got != tc.want {
			t.Errorf("ExtractSQLStatementVerb(%q) = %q, want %q", tc.sql, got, tc.want)
		}
	}
}
