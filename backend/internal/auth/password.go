package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	pbkdf2Algorithm  = "pbkdf2-sha256"
	pbkdf2Iterations = 600_000
	pbkdf2MinIter    = 100_000
	pbkdf2MaxIter    = 2_000_000
	pbkdf2SaltLen    = 16
	pbkdf2KeyLen     = 32

	MinPasswordRunes = 10
	MaxPasswordBytes = 128
)

var (
	ErrPasswordTooShort = errors.New("password must be at least 10 characters long")
	ErrPasswordTooLong  = errors.New("password must not exceed 128 bytes")
)

var pbkdf2Sem = make(chan struct{}, max(2, min(runtime.GOMAXPROCS(0), 8)))

// ValidatePassword checks password length bounds without trimming whitespace.
func ValidatePassword(password string) error {
	if utf8.RuneCountInString(password) < MinPasswordRunes {
		return ErrPasswordTooShort
	}
	if len(password) > MaxPasswordBytes {
		return ErrPasswordTooLong
	}
	return nil
}

// HashPassword derives a versioned PHC-formatted PBKDF2-SHA256 hash using stdlib crypto/pbkdf2.
func HashPassword(password string) (string, error) {
	if err := ValidatePassword(password); err != nil {
		return "", err
	}
	salt := make([]byte, pbkdf2SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate password salt: %w", err)
	}

	derived, err := derivePBKDF2(password, salt, pbkdf2Iterations, pbkdf2KeyLen)
	if err != nil {
		return "", err
	}

	return fmt.Sprintf(
		"$%s$i=%d$%s$%s",
		pbkdf2Algorithm,
		pbkdf2Iterations,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(derived),
	), nil
}

// VerifyPassword strictly parses a PHC-formatted PBKDF2-SHA256 hash and compares in constant time.
func VerifyPassword(password, encoded string) bool {
	if len(password) == 0 || len(password) > MaxPasswordBytes {
		return false
	}

	parts := strings.Split(encoded, "$")
	if len(parts) != 5 || parts[0] != "" || parts[1] != pbkdf2Algorithm {
		return false
	}
	if !strings.HasPrefix(parts[2], "i=") {
		return false
	}
	iterRaw := parts[2][2:]
	if len(iterRaw) == 0 || !isASCIIDigits(iterRaw) {
		return false
	}
	iter, err := strconv.Atoi(iterRaw)
	if err != nil || iter < pbkdf2MinIter || iter > pbkdf2MaxIter {
		return false
	}

	salt, err := base64.RawStdEncoding.Strict().DecodeString(parts[3])
	if err != nil || len(salt) < pbkdf2SaltLen {
		return false
	}
	expected, err := base64.RawStdEncoding.Strict().DecodeString(parts[4])
	if err != nil || len(expected) != pbkdf2KeyLen {
		return false
	}

	derived, err := derivePBKDF2(password, salt, iter, pbkdf2KeyLen)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

// GenerateDummyHash produces a valid PBKDF2 hash once at startup for timing-safe failed logins.
func GenerateDummyHash() string {
	buf := make([]byte, 32)
	_, _ = rand.Read(buf)
	pw := base64.RawStdEncoding.EncodeToString(buf)
	h, err := HashPassword(pw)
	if err != nil {
		// Deterministic fallback only if CSPRNG fails during startup.
		salt := make([]byte, pbkdf2SaltLen)
		derived, _ := pbkdf2.Key(sha256.New, "dummy-startup-fallback", salt, pbkdf2Iterations, pbkdf2KeyLen)
		return fmt.Sprintf(
			"$%s$i=%d$%s$%s",
			pbkdf2Algorithm,
			pbkdf2Iterations,
			base64.RawStdEncoding.EncodeToString(salt),
			base64.RawStdEncoding.EncodeToString(derived),
		)
	}
	return h
}

func derivePBKDF2(password string, salt []byte, iter, keyLen int) ([]byte, error) {
	pbkdf2Sem <- struct{}{}
	defer func() { <-pbkdf2Sem }()
	return pbkdf2.Key(sha256.New, password, salt, iter, keyLen)
}

func isASCIIDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}
