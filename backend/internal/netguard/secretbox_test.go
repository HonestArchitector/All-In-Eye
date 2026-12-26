package netguard

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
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

func TestDeriveKey32UsesPBKDF2NotBareSHA256(t *testing.T) {
	pass := "correct-horse-battery-staple"
	derived, err := deriveKey32(pass)
	if err != nil {
		t.Fatalf("deriveKey32: %v", err)
	}
	if len(derived) != 32 {
		t.Fatalf("expected 32-byte key, got %d", len(derived))
	}
	bare := sha256.Sum256([]byte(pass))
	if bytes.Equal(derived, bare[:]) {
		t.Fatalf("expected PBKDF2-derived key, got bare SHA-256 digest")
	}
	derivedAgain, err := deriveKey32(pass)
	if err != nil || !bytes.Equal(derived, derivedAgain) {
		t.Fatalf("expected deterministic PBKDF2 derivation")
	}
	// Raw 32-byte hex key bypasses PBKDF2.
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	hexKey := hex.EncodeToString(raw)
	gotHex, err := deriveKey32(hexKey)
	if err != nil || !bytes.Equal(gotHex, raw) {
		t.Fatalf("expected raw 32-byte hex key to be used directly")
	}
}
