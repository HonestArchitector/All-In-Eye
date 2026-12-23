package ingest

import "testing"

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
