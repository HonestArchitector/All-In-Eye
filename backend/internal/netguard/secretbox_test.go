package netguard

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
)

func TestSecretBoxRoundTripKeys(t *testing.T) {
	rawKey := make([]byte, 32)
	if _, err := rand.Read(rawKey); err != nil {
		t.Fatalf("rand: %v", err)
	}
	keys := []struct {
		name string
		key  string
	}{
		{"hex32", hex.EncodeToString(rawKey)},
		{"base64_32", base64.StdEncoding.EncodeToString(rawKey)},
		{"passphrase", "correct-horse-battery-staple"},
	}

	for _, tc := range keys {
		t.Run(tc.name, func(t *testing.T) {
			box, err := NewSecretBox(tc.key, false)
			if err != nil {
				t.Fatalf("NewSecretBox: %v", err)
			}
			empty, err := box.Seal("")
			if err != nil || empty != "" {
				t.Fatalf("empty Seal = (%q, %v)", empty, err)
			}
			if got, err := box.Open(""); err != nil || got != "" {
				t.Fatalf("empty Open = (%q, %v)", got, err)
			}

			enc, err := box.Seal("super-secret-password")
			if err != nil {
				t.Fatalf("Seal: %v", err)
			}
			if !strings.HasPrefix(enc, "enc:v1:") {
				t.Fatalf("expected enc:v1: prefix, got %q", enc)
			}
			if strings.Contains(enc, "super-secret-password") {
				t.Fatalf("ciphertext must not contain plaintext")
			}
			got, err := box.Open(enc)
			if err != nil || got != "super-secret-password" {
				t.Fatalf("Open = (%q, %v)", got, err)
			}
		})
	}
}

func TestSecretBoxWrongKeyAndTamperedCiphertext(t *testing.T) {
	box1, err := NewSecretBox("key-one", false)
	if err != nil {
		t.Fatalf("box1: %v", err)
	}
	box2, err := NewSecretBox("key-two", false)
	if err != nil {
		t.Fatalf("box2: %v", err)
	}

	enc, err := box1.Seal("db-pass-123")
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	if _, err := box2.Open(enc); err == nil {
		t.Fatalf("expected wrong key to fail decryption")
	}

	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(enc, "enc:v1:"))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	raw[len(raw)-1] ^= 0xff
	tampered := "enc:v1:" + base64.StdEncoding.EncodeToString(raw)
	if _, err := box1.Open(tampered); err == nil {
		t.Fatalf("expected tampered ciphertext to fail decryption")
	}
}

func TestSecretBoxPlaintextPolicy(t *testing.T) {
	if _, err := NewSecretBox("", false); err == nil {
		t.Fatalf("expected error when key is empty and allowPlaintext=false")
	}

	plainBox, err := NewSecretBox("", true)
	if err != nil {
		t.Fatalf("plainBox: %v", err)
	}
	sealed, err := plainBox.Seal("dev-pass")
	if err != nil || sealed != "plain:dev-pass" {
		t.Fatalf("unexpected plain Seal: (%q, %v)", sealed, err)
	}
	opened, err := plainBox.Open(sealed)
	if err != nil || opened != "dev-pass" {
		t.Fatalf("unexpected plain Open: (%q, %v)", opened, err)
	}

	strictBox, err := NewSecretBox("prod-key", false)
	if err != nil {
		t.Fatalf("strictBox: %v", err)
	}
	if _, err := strictBox.Open("plain:dev-pass"); err == nil {
		t.Fatalf("expected strict box to reject plaintext secret")
	}
}

func TestSecretBoxAADBindingPreventsCrossRowSwap(t *testing.T) {
	box, err := NewSecretBox("prod-key", false)
	if err != nil {
		t.Fatalf("NewSecretBox: %v", err)
	}
	aadRowA := "ws-a\x00conn-1\x00postgres"
	aadRowB := "ws-b\x00conn-2\x00postgres"
	enc, err := box.SealWithAAD("secret-a", aadRowA)
	if err != nil {
		t.Fatalf("SealWithAAD: %v", err)
	}
	got, err := box.OpenWithAAD(enc, aadRowA)
	if err != nil || got != "secret-a" {
		t.Fatalf("expected OpenWithAAD with matching AAD to succeed, got (%q, %v)", got, err)
	}
	if _, err := box.OpenWithAAD(enc, aadRowB); err == nil {
		t.Fatalf("expected OpenWithAAD with swapped row AAD to fail")
	}
	if _, err := box.OpenWithAAD(enc, ""); err == nil {
		t.Fatalf("expected OpenWithAAD with empty AAD to fail")
	}
}
