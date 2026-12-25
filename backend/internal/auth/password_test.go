package auth

import (
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestPasswordHashAndVerifyRoundTrip(t *testing.T) {
	pw := "  correct horse battery staple  " // leading/trailing spaces must be preserved
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	if !strings.HasPrefix(hash, "$pbkdf2-sha256$i=600000$") {
		t.Fatalf("unexpected hash prefix: %q", hash)
	}
	if parts := strings.Split(hash, "$"); len(parts) != 5 || parts[0] != "" {
		t.Fatalf("expected 5 $-delimited parts with leading empty string, got %d: %q", len(parts), hash)
	}
	if !VerifyPassword(pw, hash) {
		t.Fatal("expected VerifyPassword to succeed for matching password")
	}
	if VerifyPassword(strings.TrimSpace(pw), hash) {
		t.Fatal("expected VerifyPassword to fail when whitespace is trimmed")
	}
	if VerifyPassword("wrong password value", hash) {
		t.Fatal("expected VerifyPassword to fail for wrong password")
	}

	// Same password produces distinct hashes due to random salt.
	hash2, err := HashPassword(pw)
	if err != nil {
		t.Fatalf("second HashPassword failed: %v", err)
	}
	if hash == hash2 {
		t.Fatal("expected distinct salts to produce distinct hashes")
	}
}

func TestPasswordValidationBounds(t *testing.T) {
	if _, err := HashPassword("123456789"); err == nil {
		t.Fatal("expected error for 9-rune password")
	}
	// 10 multi-byte runes (20 bytes) should succeed.
	if _, err := HashPassword(strings.Repeat("é", 10)); err != nil {
		t.Fatalf("expected 10-rune password to succeed, got %v", err)
	}
	// Exactly 128 bytes succeeds.
	if _, err := HashPassword(strings.Repeat("a", 128)); err != nil {
		t.Fatalf("expected 128-byte password to succeed, got %v", err)
	}
	// 129 bytes fails.
	if _, err := HashPassword(strings.Repeat("a", 129)); err == nil {
		t.Fatal("expected error for 129-byte password")
	}
}

func TestVerifyPasswordRejectsTamperedAndBadIter(t *testing.T) {
	valid, err := HashPassword("strong-passphrase-123")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	parts := strings.Split(valid, "$")

	// Tampered derived key
	tampered := strings.Join([]string{parts[0], parts[1], parts[2], parts[3], strings.Repeat("A", len(parts[4]))}, "$")
	if VerifyPassword("strong-passphrase-123", tampered) {
		t.Fatal("expected tampered hash to fail verification")
	}

	badFormats := []string{
		"",
		"plain-text",
		fmt.Sprintf("$argon2id$i=600000$%s$%s", parts[3], parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$i=99999$%s$%s", parts[3], parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$i=2000001$%s$%s", parts[3], parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$i=+600000$%s$%s", parts[3], parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$600000$%s$%s", parts[3], parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$i=600000$short$%s", parts[4]),
		fmt.Sprintf("$pbkdf2-sha256$i=600000$%s$short", parts[3]),
		valid + "$extra",
	}
	for _, enc := range badFormats {
		if VerifyPassword("strong-passphrase-123", enc) {
			t.Errorf("expected VerifyPassword to reject malformed hash %q", enc)
		}
	}
}

func TestPasswordConcurrencyAndDummyHash(t *testing.T) {
	dummy := GenerateDummyHash()
	if !strings.HasPrefix(dummy, "$pbkdf2-sha256$i=600000$") {
		t.Fatalf("unexpected dummy hash format: %q", dummy)
	}
	if VerifyPassword("anything-at-all-123", dummy) {
		t.Fatal("dummy hash must not match arbitrary password")
	}

	hash, err := HashPassword("concurrent-secret-pw")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	var wg sync.WaitGroup
	errs := make(chan string, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if !VerifyPassword("concurrent-secret-pw", hash) {
				errs <- "concurrent VerifyPassword returned false"
			}
		}()
	}
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatal(msg)
	}
}

func TestNormalizeEmail(t *testing.T) {
	got, err := NormalizeEmail("  Alice@Example.COM ")
	if err != nil || got != "alice@example.com" {
		t.Fatalf("expected alice@example.com, got %q (err=%v)", got, err)
	}
	for _, bad := range []string{"", "no-at-sign", "@example.com", "alice@", "a@b@c", "a b@example.com", "a\nb@example.com", strings.Repeat("a", 250) + "@b.com"} {
		if _, err := NormalizeEmail(bad); err == nil {
			t.Errorf("expected error for invalid email %q", bad)
		}
	}
}
