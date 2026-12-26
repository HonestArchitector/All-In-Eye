package ingest

import (
	"strings"
	"testing"
)

func TestScrubPII(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "email in path",
			in:   "/api/users/alice.smith@example.com/profile",
			want: "/api/users/:email/profile",
		},
		{
			name: "jwt in path",
			in:   "/api/auth/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c/verify",
			want: "/api/auth/:redacted/verify",
		},
		{
			name: "stripe and github secrets",
			in:   "/api/hooks/sk_live_abc123XYZ999/ghp_1234567890abcdef",
			want: "/api/hooks/:redacted/:redacted",
		},
		{
			name: "international phone",
			in:   "/api/sms/+1-415-555-2671/send",
			want: "/api/sms/:phone/send",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := NormalizeHTTPRoute(tc.in)
			if got != tc.want {
				t.Fatalf("NormalizeHTTPRoute(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}

	// Redis keys containing emails or secrets must collapse to wildcard
	if got := NormalizeRedisKey("GET session:alice@company.io"); got != "session:*" {
		t.Fatalf("NormalizeRedisKey email = %q, want session:*", got)
	}
	if got := NormalizeRedisKey("SET token:nat_0123456789abcdef01234567"); got != "token:*" {
		t.Fatalf("NormalizeRedisKey token = %q, want token:*", got)
	}
}

func TestScrubPIIExpanded(t *testing.T) {
	redactedCases := []struct {
		name string
		in   string
		mustNotContain []string
		mustContain    string
	}{
		{
			name:           "bearer header",
			in:             "Authorization: Bearer abcDEF123_456-xyz",
			mustNotContain: []string{"abcDEF123_456-xyz"},
			mustContain:    "Bearer <redacted>",
		},
		{
			name:           "basic header",
			in:             "Authorization: Basic dXNlcjpwYXNzMTIz",
			mustNotContain: []string{"dXNlcjpwYXNzMTIz"},
			mustContain:    "Basic <redacted>",
		},
		{
			name:           "dsn password before email",
			in:             "postgres://admin:S3cr3tP@ss!@db.internal:5432/app",
			mustNotContain: []string{"S3cr3tP@ss!"},
			mustContain:    "postgres://admin:<redacted>@db.internal:5432/app",
		},
		{
			name:           "openai project key",
			in:             "key=sk-proj-abc123XYZ789_000",
			mustNotContain: []string{"sk-proj-abc123XYZ789_000"},
			mustContain:    "<redacted>",
		},
		{
			name:           "anthropic key",
			in:             "token sk-ant-api03-secretvalue123",
			mustNotContain: []string{"sk-ant-api03-secretvalue123"},
			mustContain:    "<redacted>",
		},
		{
			name:           "google api key",
			in:             "AIzaSyD-1234567890abcdefghijklmnopqrstuvw",
			mustNotContain: []string{"AIzaSyD-1234567890abcdefghijklmnopqrstuvw"},
			mustContain:    "<redacted>",
		},
		{
			name:           "github user token and slack app token and sendgrid",
			in:             "ghu_abcdef123456 xapp-1-A012-3456-xyz SG.abcdefghijklmnop.1234567890",
			mustNotContain: []string{"ghu_abcdef123456", "xapp-1-A012-3456-xyz", "SG.abcdefghijklmnop"},
			mustContain:    "<redacted>",
		},
		{
			name:           "kv password",
			in:             "db password=mySuperSecret123;host=localhost",
			mustNotContain: []string{"mySuperSecret123"},
			mustContain:    "password=<redacted>",
		},
		{
			name:           "pem private key",
			in:             "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----",
			mustNotContain: []string{"MIIEpAIBAAKCAQEA12345"},
			mustContain:    "<private_key>",
		},
		{
			name:           "valid visa pan",
			in:             "card 4532 0151 1283 0366 declined",
			mustNotContain: []string{"4532", "0366"},
			mustContain:    "<pan>",
		},
		{
			name:           "valid mastercard pan",
			in:             "card=5425-2334-3010-9903",
			mustNotContain: []string{"5425", "9903"},
			mustContain:    "<pan>",
		},
		{
			name:           "valid mir pan",
			in:             "mir 2200 7001 0000 0016 ok",
			mustNotContain: []string{"2200", "0016"},
			mustContain:    "<pan>",
		},
		{
			name:           "ru phone formatted",
			in:             "call 8 (999) 123-45-67 now",
			mustNotContain: []string{"999", "123-45-67"},
			mustContain:    "<phone>",
		},
		{
			name:           "ru phone compact",
			in:             "sms=89991234567",
			mustNotContain: []string{"89991234567"},
			mustContain:    "<phone>",
		},
		{
			name:           "ru snils",
			in:             "snils 123-456-789 01",
			mustNotContain: []string{"123-456-789 01"},
			mustContain:    "<snils>",
		},
		{
			name:           "ru inn cyrillic",
			in:             "ИНН: 7707083893",
			mustNotContain: []string{"7707083893"},
			mustContain:    "<inn>",
		},
		{
			name:           "ru inn latin",
			in:             "inn=770708389301",
			mustNotContain: []string{"770708389301"},
			mustContain:    "<inn>",
		},
		{
			name:           "ipv4",
			in:             "client 192.168.1.42 failed",
			mustNotContain: []string{"192.168.1.42"},
			mustContain:    "<ip>",
		},
		{
			name:           "ipv6",
			in:             "peer 2001:db8::1 timeout",
			mustNotContain: []string{"2001:db8::1"},
			mustContain:    "<ip>",
		},
		{
			name:           "query token param",
			in:             "GET /hook?token=abc123secret&ok=1",
			mustNotContain: []string{"abc123secret"},
			mustContain:    "token=<redacted>",
		},
		{
			name:           "authorization custom scheme header",
			in:             "Authorization: ApiKey my-raw-secret-val",
			mustNotContain: []string{"my-raw-secret-val"},
			mustContain:    "Authorization: <redacted>",
		},
		{
			name:           "cookie header",
			in:             "Cookie: session=supersecretcookie; theme=dark",
			mustNotContain: []string{"supersecretcookie"},
			mustContain:    "Cookie: <redacted>",
		},
		{
			name:           "set-cookie header",
			in:             "Set-Cookie: sid=xyz987secret; HttpOnly; Secure",
			mustNotContain: []string{"xyz987secret"},
			mustContain:    "Set-Cookie: <redacted>",
		},
		{
			name:           "redis empty-user password url",
			in:             "redis://:myRedisPass@cache.internal:6379/0",
			mustNotContain: []string{"myRedisPass"},
			mustContain:    "redis://:<redacted>@cache.internal:6379/0",
		},
	}

	for _, tc := range redactedCases {
		t.Run(tc.name, func(t *testing.T) {
			got := ScrubPII(tc.in)
			for _, bad := range tc.mustNotContain {
				if strings.Contains(got, bad) {
					t.Fatalf("ScrubPII(%q) leaked %q in %q", tc.in, bad, got)
				}
			}
			if !strings.Contains(got, tc.mustContain) {
				t.Fatalf("ScrubPII(%q) = %q, expected to contain %q", tc.in, got, tc.mustContain)
			}
		})
	}

	// False-positive checks: must NOT redact
	noChangeCases := []string{
		"ts=1734700000000",          // Unix ms timestamp
		"badpan 4532 0151 1283 0367", // Fails Luhn checksum
		"time 12:34:56",             // Clock time
		"id=svc:api:v1",             // Colon-delimited service ID
	}
	for _, in := range noChangeCases {
		if got := ScrubPII(in); got != in {
			t.Fatalf("ScrubPII(%q) falsely modified to %q", in, got)
		}
	}
}

func TestSanitizeSQLAndStripURLQuery(t *testing.T) {
	sqlIn := "SELECT id, name FROM users WHERE id = 42 AND email = 'alice@example.com' AND status IN (1, 2, 3)"
	sqlGot := SanitizeSQLStatement(sqlIn)
	if strings.Contains(sqlGot, "42") || strings.Contains(sqlGot, "alice@example.com") || strings.Contains(sqlGot, "1, 2, 3") {
		t.Fatalf("expected literals masked in SQL, got %q", sqlGot)
	}
	if !strings.Contains(sqlGot, "SELECT id, name FROM users") || !strings.Contains(sqlGot, "IN (?, ?, ?)") {
		t.Fatalf("expected SQL structure preserved, got %q", sqlGot)
	}

	insertIn := "INSERT INTO orders (user_id, note) VALUES (99, 'secret''note')"
	insertGot := SanitizeSQLStatement(insertIn)
	if strings.Contains(insertGot, "99") || strings.Contains(insertGot, "secret") {
		t.Fatalf("expected INSERT literals masked, got %q", insertGot)
	}
	if !strings.Contains(insertGot, "INSERT INTO orders") {
		t.Fatalf("expected INSERT table preserved, got %q", insertGot)
	}

	mysqlIn := `SELECT * FROM users WHERE note = 'O\'Brien alice@example.com' AND status = 'active'`
	mysqlGot := SanitizeSQLStatement(mysqlIn)
	if strings.Contains(mysqlGot, "Brien") || strings.Contains(mysqlGot, "alice@example.com") || strings.Contains(mysqlGot, "active") {
		t.Fatalf("expected MySQL backslash-escaped literal masked, got %q", mysqlGot)
	}
	if !strings.Contains(mysqlGot, "SELECT * FROM users") {
		t.Fatalf("expected MySQL table preserved, got %q", mysqlGot)
	}

	mysqlTrailIn := `SELECT * FROM users WHERE name = 'foo\\' AND id = 42`
	mysqlTrailGot := SanitizeSQLStatement(mysqlTrailIn)
	wantTrail := `SELECT * FROM users WHERE name = '?' AND id = ?`
	if mysqlTrailGot != wantTrail {
		t.Fatalf("SanitizeSQLStatement(%q) = %q, want %q", mysqlTrailIn, mysqlTrailGot, wantTrail)
	}

	urlGot := StripURLQuery("https://api.example.com/v1/users?token=secret&email=a@b.com")
	if urlGot != "https://api.example.com/v1/users" {
		t.Fatalf("StripURLQuery = %q, want query removed", urlGot)
	}
}
