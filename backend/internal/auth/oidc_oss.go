//go:build !enterprise

package auth

// OIDCConfig preserves YAML config compatibility in the OSS build.
// Native OIDC / JWKS RS256/ES256 verification is available in AINE Enterprise.
type OIDCConfig struct {
	Issuer       string `yaml:"issuer"`
	Audience     string `yaml:"audience"`
	JWKSURL      string `yaml:"jwksUrl"`
	JWKSFile     string `yaml:"jwksFile"`
	GroupsClaim  string `yaml:"groupsClaim"`
	CacheTTLSecs int    `yaml:"cacheTtlSecs"`
}

type oidcVerifier struct{}

func newOIDCVerifier(_ OIDCConfig) *oidcVerifier {
	return nil
}

func (*oidcVerifier) verifyToken(_ string, _, _ []string, _ string) (Principal, error) {
	return Principal{}, ErrUnauthorized
}
