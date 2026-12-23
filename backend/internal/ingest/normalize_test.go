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
