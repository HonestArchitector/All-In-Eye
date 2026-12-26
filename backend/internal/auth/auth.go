package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

var (
	ErrUnauthorized  = errors.New("unauthorized")
	ErrForbidden     = errors.New("forbidden")
	ErrWeakJWTSecret = errors.New("jwtSecret must be at least 32 bytes")
)

const MinJWTSecretLen = 32

// Role defines RBAC access levels in ascending order of privilege.
type Role string

const (
	RoleViewer Role = "viewer"
	RoleEditor Role = "editor"
	RoleAdmin  Role = "admin"

	SessionCookieName = "aine_session"
)

func roleRank(r Role) int {
	switch Role(strings.ToLower(strings.TrimSpace(string(r)))) {
	case RoleAdmin:
		return 3
	case RoleEditor:
		return 2
	case RoleViewer:
		return 1
	default:
		return 0
	}
}

// NormalizeRole returns a canonical Role or RoleViewer if unrecognized.
func NormalizeRole(raw string) Role {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "admin":
		return RoleAdmin
	case "editor":
		return RoleEditor
	case "viewer":
		return RoleViewer
	default:
		return RoleViewer
	}
}

// Allows returns true if r has at least the privileges of required.
func (r Role) Allows(required Role) bool {
	return roleRank(r) >= roleRank(required)
}

// Principal represents an authenticated caller.
type Principal struct {
	Subject     string   `json:"subject"`
	Email       string   `json:"email,omitempty"`
	DisplayName string   `json:"displayName,omitempty"`
	Role        Role     `json:"role"`
	Workspaces  []string `json:"workspaces,omitempty"` // empty means access to all workspaces
	AuthMethod  string   `json:"authMethod"`
}

// AllowsWorkspace checks whether the principal can access workspaceID.
func (p Principal) AllowsWorkspace(workspaceID string) bool {
	if p.Role == RoleAdmin || len(p.Workspaces) == 0 {
		return true
	}
	for _, allowed := range p.Workspaces {
		if allowed == "*" || allowed == workspaceID {
			return true
		}
	}
	return false
}

// TokenEntry configures a static API bearer token (or its SHA-256 hash) with a bound RBAC role.
type TokenEntry struct {
	Name       string   `yaml:"name"`
	Token      string   `yaml:"token"`
	TokenHash  string   `yaml:"tokenHash"` // optional hex-encoded SHA-256 digest of the token
	Role       string   `yaml:"role"`
	Workspaces []string `yaml:"workspaces"`
}

// LocalAuthConfig configures optional local email/password authentication and server-side browser sessions.
type LocalAuthConfig struct {
	Enabled      bool   `yaml:"enabled"`
	SessionTTL   string `yaml:"sessionTtl"`   // default "168h"
	IdleTTL      string `yaml:"idleTtl"`      // default "24h"
	InviteTTL    string `yaml:"inviteTtl"`    // default "72h"
	CookieSecure string `yaml:"cookieSecure"` // "auto" | "true" | "false", default "auto"
}

// ParseSessionTTL returns the configured session lifetime (default 168h).
func (c LocalAuthConfig) ParseSessionTTL() time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(c.SessionTTL)); err == nil && d > 0 {
		return d
	}
	return 168 * time.Hour
}

// ParseIdleTTL returns the configured idle session timeout (default 24h).
func (c LocalAuthConfig) ParseIdleTTL() time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(c.IdleTTL)); err == nil && d > 0 {
		return d
	}
	return 24 * time.Hour
}

// ParseInviteTTL returns the configured default invite lifetime (default 72h).
func (c LocalAuthConfig) ParseInviteTTL() time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(c.InviteTTL)); err == nil && d > 0 {
		return d
	}
	return 72 * time.Hour
}

// EffectiveCookieSecure returns the normalized cookieSecure mode ("auto", "true", or "false").
func (c LocalAuthConfig) EffectiveCookieSecure() string {
	switch strings.ToLower(strings.TrimSpace(c.CookieSecure)) {
	case "true", "1", "yes":
		return "true"
	case "false", "0", "no":
		return "false"
	default:
		return "auto"
	}
}

// NormalizeEmail normalizes and validates an email address for local auth.
func NormalizeEmail(raw string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if email == "" {
		return "", errors.New("email is required")
	}
	if len(email) > 254 {
		return "", errors.New("email must not exceed 254 characters")
	}
	for i := 0; i < len(email); i++ {
		ch := email[i]
		if ch < 0x20 || ch == 0x7f || ch == ' ' || ch == '\t' {
			return "", errors.New("email contains invalid characters")
		}
	}
	at := strings.IndexByte(email, '@')
	if at <= 0 || at >= len(email)-1 || strings.IndexByte(email[at+1:], '@') != -1 {
		return "", errors.New("invalid email address")
	}
	return email, nil
}

// Config controls optional RBAC and SSO authentication.
// When Enabled is false, Atlas operates in open single-team Docker mode (local admin).
type Config struct {
	Enabled             bool            `yaml:"enabled"`
	JWTSecret           string          `yaml:"jwtSecret"`
	JWTIssuer           string          `yaml:"jwtIssuer"`
	JWTAudience         string          `yaml:"jwtAudience"`
	OIDC                OIDCConfig      `yaml:"oidc"`
	LocalAuth           LocalAuthConfig `yaml:"localAuth"`
	TrustedProxyHeaders bool            `yaml:"trustedProxyHeaders"`
	TrustedProxyCIDRs   []string        `yaml:"trustedProxyCidrs"`
	DefaultRole         string          `yaml:"defaultRole"`
	AdminGroups         []string        `yaml:"adminGroups"`
	EditorGroups        []string        `yaml:"editorGroups"`
	Tokens              []TokenEntry    `yaml:"tokens"`
}

// TokenVerifier validates a raw bearer token against an external store (e.g. hashed DB tokens).
type TokenVerifier func(ctx context.Context, rawToken string) (Principal, bool)

// SessionVerifier validates a raw browser session cookie token against an external store.
type SessionVerifier func(ctx context.Context, rawToken string) (Principal, bool)

// HashToken returns the lowercase hex-encoded SHA-256 digest of a raw API token.
func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// Validate checks authentication configuration invariants.
func (c Config) Validate() error {
	if c.JWTSecret != "" && len(c.JWTSecret) < MinJWTSecretLen {
		return ErrWeakJWTSecret
	}
	return nil
}

// Authenticator validates HTTP requests according to Config.
type Authenticator struct {
	cfg             Config
	jwtSecretWeak   bool
	trustedCIDRs    []netip.Prefix
	tokenVerifier   TokenVerifier
	sessionVerifier SessionVerifier
	oidc            *oidcVerifier
}

func NewAuthenticator(cfg Config) *Authenticator {
	a := &Authenticator{
		cfg:  cfg,
		oidc: newOIDCVerifier(cfg.OIDC),
	}
	if cfg.JWTSecret != "" && len(cfg.JWTSecret) < MinJWTSecretLen {
		a.jwtSecretWeak = true
		slog.Error("auth.jwtSecret is shorter than minimum required length; HS256 JWT verification disabled",
			"min_bytes", MinJWTSecretLen,
			"actual_bytes", len(cfg.JWTSecret),
		)
	}
	for _, raw := range cfg.TrustedProxyCIDRs {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if !strings.Contains(s, "/") {
			if addr, err := netip.ParseAddr(s); err == nil {
				bits := 32
				if addr.Is6() {
					bits = 128
				}
				a.trustedCIDRs = append(a.trustedCIDRs, netip.PrefixFrom(addr, bits))
			}
			continue
		}
		if pfx, err := netip.ParsePrefix(s); err == nil {
			a.trustedCIDRs = append(a.trustedCIDRs, pfx)
		}
	}
	return a
}

// SetTokenVerifier attaches a dynamic verifier (e.g. SHA-256 DB token lookup) to the authenticator.
func (a *Authenticator) SetTokenVerifier(fn TokenVerifier) {
	if a != nil {
		a.tokenVerifier = fn
	}
}

// SetSessionVerifier attaches a dynamic browser session cookie verifier to the authenticator.
func (a *Authenticator) SetSessionVerifier(fn SessionVerifier) {
	if a != nil {
		a.sessionVerifier = fn
	}
}

// LocalAuthConfig returns the configured local authentication settings.
func (a *Authenticator) LocalAuthConfig() LocalAuthConfig {
	if a == nil {
		return LocalAuthConfig{}
	}
	return a.cfg.LocalAuth
}

// LocalAuthEnabled reports whether local email/password auth is enabled together with RBAC.
func (a *Authenticator) LocalAuthEnabled() bool {
	return a != nil && a.cfg.Enabled && a.cfg.LocalAuth.Enabled
}

// IsTrustedProxy reports whether remoteAddr belongs to one of the configured TrustedProxyCIDRs.
// Fails closed: returns false unless TrustedProxyCIDRs is explicitly configured.
func (a *Authenticator) IsTrustedProxy(remoteAddr string) bool {
	if a == nil || len(a.trustedCIDRs) == 0 {
		return false
	}
	host := strings.TrimSpace(remoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	for _, pfx := range a.trustedCIDRs {
		if pfx.Contains(addr) {
			return true
		}
	}
	return false
}

func (a *Authenticator) Enabled() bool {
	return a != nil && a.cfg.Enabled
}

// Authenticate extracts and verifies the caller's Principal from the HTTP request.
func (a *Authenticator) Authenticate(r *http.Request) (Principal, error) {
	if a == nil || !a.cfg.Enabled {
		return Principal{
			Subject:    "local",
			Role:       RoleAdmin,
			AuthMethod: "none",
		}, nil
	}

	// 1. Bearer token (static API token, DB hashed token, or HS256 JWT)
	if authHeader := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		token := strings.TrimSpace(authHeader[7:])
		if p, ok := a.matchStaticToken(token); ok {
			return p, nil
		}
		if a.tokenVerifier != nil {
			if p, ok := a.tokenVerifier(r.Context(), token); ok {
				return p, nil
			}
		}
		if a.cfg.JWTSecret != "" && !a.jwtSecretWeak {
			if p, err := a.verifyHS256JWT(token); err == nil {
				return p, nil
			}
		}
		if a.oidc != nil {
			if p, err := a.oidc.verifyToken(token, a.cfg.AdminGroups, a.cfg.EditorGroups, a.cfg.DefaultRole); err == nil {
				return p, nil
			}
		}
		return Principal{}, ErrUnauthorized
	}

	// 2. X-Atlas-Token header (convenient for CI webhooks / OTLP exporters)
	if apiToken := strings.TrimSpace(r.Header.Get("X-Atlas-Token")); apiToken != "" {
		if p, ok := a.matchStaticToken(apiToken); ok {
			return p, nil
		}
		if a.tokenVerifier != nil {
			if p, ok := a.tokenVerifier(r.Context(), apiToken); ok {
				return p, nil
			}
		}
		return Principal{}, ErrUnauthorized
	}

	// 3. Trusted Reverse-Proxy SSO headers (oauth2-proxy, Keycloak, Pomerium, Authelia, Cloudflare Access)
	if a.cfg.TrustedProxyHeaders && a.IsTrustedProxy(r.RemoteAddr) {
		user := firstHeader(r, "X-Auth-User", "X-Forwarded-User", "X-Auth-Request-User")
		email := firstHeader(r, "X-Auth-Email", "X-Forwarded-Email", "X-Auth-Request-Email")
		if user != "" || email != "" {
			subject := user
			if subject == "" {
				subject = email
			}
			role := a.resolveProxyRole(r)
			var workspaces []string
			if rawWS := strings.TrimSpace(r.Header.Get("X-Auth-Workspaces")); rawWS != "" {
				for _, part := range strings.Split(rawWS, ",") {
					if trimmed := strings.TrimSpace(part); trimmed != "" {
						workspaces = append(workspaces, trimmed)
					}
				}
			}
			return Principal{
				Subject:    subject,
				Email:      email,
				Role:       role,
				Workspaces: workspaces,
				AuthMethod: "proxy-sso",
			}, nil
		}
	}

	// 4. Local browser session cookie (aine_session)
	if a.sessionVerifier != nil {
		if cookie, err := r.Cookie(SessionCookieName); err == nil {
			if rawToken := strings.TrimSpace(cookie.Value); rawToken != "" {
				if p, ok := a.sessionVerifier(r.Context(), rawToken); ok {
					p.AuthMethod = "session"
					return p, nil
				}
			}
		}
	}

	return Principal{}, ErrUnauthorized
}

func (a *Authenticator) matchStaticToken(candidate string) (Principal, bool) {
	if candidate == "" {
		return Principal{}, false
	}
	candidateHash := HashToken(candidate)
	for _, entry := range a.cfg.Tokens {
		matched := false
		if entry.Token != "" && subtle.ConstantTimeCompare([]byte(candidate), []byte(entry.Token)) == 1 {
			matched = true
		}
		if !matched && entry.TokenHash != "" && subtle.ConstantTimeCompare([]byte(candidateHash), []byte(strings.ToLower(strings.TrimSpace(entry.TokenHash)))) == 1 {
			matched = true
		}
		if matched {
			name := entry.Name
			if name == "" {
				name = "api-token"
			}
			return Principal{
				Subject:    name,
				Role:       NormalizeRole(entry.Role),
				Workspaces: entry.Workspaces,
				AuthMethod: "token",
			}, true
		}
	}
	return Principal{}, false
}

func (a *Authenticator) resolveProxyRole(r *http.Request) Role {
	if explicit := strings.TrimSpace(r.Header.Get("X-Auth-Role")); explicit != "" {
		return NormalizeRole(explicit)
	}
	groupsRaw := firstHeader(r, "X-Auth-Groups", "X-Forwarded-Groups", "X-Auth-Request-Groups")
	if groupsRaw != "" {
		groups := make(map[string]struct{})
		for _, g := range strings.Split(groupsRaw, ",") {
			if trimmed := strings.ToLower(strings.TrimSpace(g)); trimmed != "" {
				groups[trimmed] = struct{}{}
			}
		}
		for _, adminGroup := range a.cfg.AdminGroups {
			if _, ok := groups[strings.ToLower(strings.TrimSpace(adminGroup))]; ok {
				return RoleAdmin
			}
		}
		for _, editorGroup := range a.cfg.EditorGroups {
			if _, ok := groups[strings.ToLower(strings.TrimSpace(editorGroup))]; ok {
				return RoleEditor
			}
		}
	}
	if a.cfg.DefaultRole != "" {
		return NormalizeRole(a.cfg.DefaultRole)
	}
	return RoleViewer
}

type jwtClaims struct {
	Sub        string   `json:"sub"`
	Email      string   `json:"email"`
	Role       string   `json:"role"`
	Workspaces []string `json:"workspaces"`
	Exp        int64    `json:"exp"`
	Nbf        int64    `json:"nbf,omitempty"`
	Iss        string   `json:"iss,omitempty"`
	Aud        any      `json:"aud,omitempty"`
}

func (a *Authenticator) verifyHS256JWT(token string) (Principal, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return Principal{}, ErrUnauthorized
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return Principal{}, ErrUnauthorized
	}
	var hdr struct {
		Alg string `json:"alg"`
	}
	if err := json.Unmarshal(headerBytes, &hdr); err != nil || hdr.Alg != "HS256" {
		return Principal{}, ErrUnauthorized
	}

	signingInput := parts[0] + "." + parts[1]
	mac := hmac.New(sha256.New, []byte(a.cfg.JWTSecret))
	_, _ = mac.Write([]byte(signingInput))
	expectedSig := mac.Sum(nil)

	actualSig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || subtle.ConstantTimeCompare(actualSig, expectedSig) != 1 {
		return Principal{}, ErrUnauthorized
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Principal{}, ErrUnauthorized
	}
	var claims jwtClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return Principal{}, ErrUnauthorized
	}
	now := time.Now().Unix()
	if claims.Exp <= 0 || now >= claims.Exp {
		return Principal{}, ErrUnauthorized
	}
	if claims.Nbf > 0 && now < claims.Nbf {
		return Principal{}, ErrUnauthorized
	}
	if a.cfg.JWTIssuer != "" && claims.Iss != a.cfg.JWTIssuer {
		return Principal{}, ErrUnauthorized
	}
	if a.cfg.JWTAudience != "" && !jwtAudienceContains(claims.Aud, a.cfg.JWTAudience) {
		return Principal{}, ErrUnauthorized
	}
	sub := claims.Sub
	if sub == "" {
		sub = claims.Email
	}
	if sub == "" {
		sub = "jwt-user"
	}
	role := NormalizeRole(claims.Role)
	if claims.Role == "" && a.cfg.DefaultRole != "" {
		role = NormalizeRole(a.cfg.DefaultRole)
	}
	return Principal{
		Subject:    sub,
		Email:      claims.Email,
		Role:       role,
		Workspaces: claims.Workspaces,
		AuthMethod: "jwt",
	}, nil
}

// SignHS256JWT is a helper used in tests and CLI token tooling to create HS256 JWTs.
func SignHS256JWT(secret string, subject, email string, role Role, workspaces []string, exp time.Time) string {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	claims := jwtClaims{
		Sub:        subject,
		Email:      email,
		Role:       string(role),
		Workspaces: workspaces,
	}
	if !exp.IsZero() {
		claims.Exp = exp.Unix()
	}
	payloadBytes, _ := json.Marshal(claims)
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	signingInput := header + "." + payload
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signingInput + "." + sig
}

func jwtAudienceContains(aud any, want string) bool {
	switch v := aud.(type) {
	case string:
		return v == want
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == want {
				return true
			}
		}
		return false
	default:
		return false
	}
}

func firstHeader(r *http.Request, names ...string) string {
	for _, n := range names {
		if v := strings.TrimSpace(r.Header.Get(n)); v != "" {
			return v
		}
	}
	return ""
}
