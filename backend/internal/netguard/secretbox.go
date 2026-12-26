package netguard

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
)

const (
	encPrefix          = "enc:v1:"
	plainPrefix        = "plain:"
	pbkdf2Salt         = "aine-secretbox-v1"
	pbkdf2Iterations   = 100_000
	pbkdf2DerivedBytes = 32
)

// SecretBox encrypts and decrypts stored target credentials using AES-256-GCM.
// When constructed without a key and allowPlaintext=true, values are prefixed with "plain:".
type SecretBox struct {
	aead           cipher.AEAD
	allowPlaintext bool
}

// NewSecretBox builds a SecretBox from a hex/base64 32-byte key or passphrase (derived via PBKDF2-HMAC-SHA256).
// If key is empty, allowPlaintext must be true or an error is returned.
func NewSecretBox(key string, allowPlaintext bool) (*SecretBox, error) {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		if !allowPlaintext {
			return nil, errors.New("connect encryption key is required when plaintext fallback is disabled")
		}
		return &SecretBox{allowPlaintext: true}, nil
	}

	derived, err := deriveKey32(trimmed)
	if err != nil {
		return nil, fmt.Errorf("derive secretbox key: %w", err)
	}
	block, err := aes.NewCipher(derived)
	if err != nil {
		return nil, fmt.Errorf("init AES cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init AES-GCM: %w", err)
	}
	return &SecretBox{
		aead:           aead,
		allowPlaintext: allowPlaintext,
	}, nil
}

// deriveKey32 accepts a 32-byte hex or base64 key directly; otherwise derives a 32-byte key via PBKDF2-HMAC-SHA256.
func deriveKey32(raw string) ([]byte, error) {
	if len(raw) == 64 {
		if b, err := hex.DecodeString(raw); err == nil && len(b) == 32 {
			return b, nil
		}
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding,
		base64.RawStdEncoding,
		base64.URLEncoding,
		base64.RawURLEncoding,
	} {
		if b, err := enc.DecodeString(raw); err == nil && len(b) == 32 {
			return b, nil
		}
	}
	return pbkdf2.Key(sha256.New, raw, []byte(pbkdf2Salt), pbkdf2Iterations, pbkdf2DerivedBytes)
}

// Seal encrypts plaintext with empty AAD. Empty plaintext always seals to "".
func (b *SecretBox) Seal(plaintext string) (string, error) {
	return b.SealWithAAD(plaintext, "")
}

// SealWithAAD encrypts plaintext bound to additional authenticated data (aad)
// to prevent ciphertext relocation across rows or workspaces.
func (b *SecretBox) SealWithAAD(plaintext, aad string) (string, error) {
	if plaintext == "" {
		return "", nil
	}
	if b == nil {
		return "", errors.New("secret box is not initialized")
	}
	if b.aead == nil {
		if !b.allowPlaintext {
			return "", errors.New("secret box has no encryption key configured")
		}
		return plainPrefix + plaintext, nil
	}
	nonce := make([]byte, b.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}
	var aadBytes []byte
	if aad != "" {
		aadBytes = []byte(aad)
	}
	sealed := b.aead.Seal(nonce, nonce, []byte(plaintext), aadBytes)
	return encPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

// Open decrypts an encoded secret with empty AAD. Empty input always opens to "".
func (b *SecretBox) Open(encoded string) (string, error) {
	return b.OpenWithAAD(encoded, "")
}

// OpenWithAAD decrypts an encoded secret verifying additional authenticated data (aad).
func (b *SecretBox) OpenWithAAD(encoded, aad string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if b == nil {
		return "", errors.New("secret box is not initialized")
	}
	if strings.HasPrefix(encoded, plainPrefix) {
		if !b.allowPlaintext {
			return "", errors.New("plaintext secrets are disabled by configuration")
		}
		return strings.TrimPrefix(encoded, plainPrefix), nil
	}
	if !strings.HasPrefix(encoded, encPrefix) {
		return "", errors.New("unrecognized secret encoding prefix")
	}
	if b.aead == nil {
		return "", errors.New("cannot decrypt secret without encryption key")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, encPrefix))
	if err != nil {
		return "", fmt.Errorf("decode secret base64: %w", err)
	}
	nonceSize := b.aead.NonceSize()
	if len(raw) < nonceSize {
		return "", errors.New("encrypted secret payload is truncated")
	}
	var aadBytes []byte
	if aad != "" {
		aadBytes = []byte(aad)
	}
	plaintext, err := b.aead.Open(nil, raw[:nonceSize], raw[nonceSize:], aadBytes)
	if err != nil {
		return "", fmt.Errorf("decrypt secret: %w", err)
	}
	return string(plaintext), nil
}
