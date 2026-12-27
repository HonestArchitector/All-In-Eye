package config

import (
	"fmt"
	"os"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
)

// IdentityConfig configures canonical service alias mappings used during ingestion.
type IdentityConfig struct {
	ServiceAliases map[string]string `yaml:"serviceAliases"`
}

// AtlasConfig defines optional pull-scraping sources, security, retention, OTLP, telemetry, notifications, and Enterprise auth loaded from atlas.yaml.
type AtlasConfig struct {
	Playground    bool                `yaml:"playground"`
	Auth          auth.Config         `yaml:"auth"`
	Enterprise    EnterpriseConfig    `yaml:"enterprise"`
	Identity      IdentityConfig      `yaml:"identity"`
	Security      SecurityConfig      `yaml:"security"`
	Retention     RetentionConfig     `yaml:"retention"`
	OTLP          OTLPConfig          `yaml:"otlp"`
	Telemetry     TelemetryConfig     `yaml:"telemetry"`
	Notifications NotificationsConfig `yaml:"notifications"`
	Connect       ConnectConfig       `yaml:"connect"`
	Scrape        ScrapeConfig        `yaml:"scrape"`
}

// ConnectConfig configures manual + Connect infrastructure onboarding and SSRF guardrails.
type ConnectConfig struct {
	Enabled                *bool    `yaml:"enabled"`
	AllowedCIDRs           []string `yaml:"allowedCidrs"`
	AllowPrivateNetworks   bool     `yaml:"allowPrivateNetworks"`
	ProbeTimeout           string   `yaml:"probeTimeout"`
	MaxTargetsPerWorkspace int      `yaml:"maxTargetsPerWorkspace"`
	EncryptionKey          string   `yaml:"encryptionKey"`
	EncryptionKeyFile      string   `yaml:"encryptionKeyFile"`
	AllowPlaintextSecrets  bool     `yaml:"allowPlaintextSecrets"`
}

// ParseProbeTimeout returns the configured probe timeout (default 3s, capped at 5s).
func (c ConnectConfig) ParseProbeTimeout() time.Duration {
	if strings.TrimSpace(c.ProbeTimeout) == "" {
		return 3 * time.Second
	}
	d, err := time.ParseDuration(strings.TrimSpace(c.ProbeTimeout))
	if err != nil || d <= 0 {
		return 3 * time.Second
	}
	if d > 5*time.Second {
		return 5 * time.Second
	}
	return d
}

// TelemetryConfig configures memory bounds and raw payload retention for live OTLP telemetry.
type TelemetryConfig struct {
	MaxTraces        int  `yaml:"maxTraces"`
	MaxSpansPerTrace int  `yaml:"maxSpansPerTrace"`
	MaxLogs          int  `yaml:"maxLogs"`
	MaxErrorGroups   int  `yaml:"maxErrorGroups"`
	StoreRawLogs     bool `yaml:"storeRawLogs"`
}

// EnterpriseConfig configures offline Ed25519 license verification (zero phone-home).
type EnterpriseConfig struct {
	LicenseFile      string `yaml:"licenseFile"`
	LicensePublicKey string `yaml:"licensePublicKey"`
}

// NotificationsConfig configures drift and board collaboration webhooks (Slack, MS Teams, Telegram, Generic).
type NotificationsConfig struct {
	Webhooks             []notify.WebhookConfig `yaml:"webhooks"`
	AllowPrivateWebhooks bool                   `yaml:"allowPrivateWebhooks"`
	Digest               DigestConfig           `yaml:"digest"`
}

// DigestConfig configures the optional opt-in weekly architecture drift digest scheduler.
type DigestConfig struct {
	Enabled          bool     `yaml:"enabled"`          // default false (opt-in)
	DayOfWeek        string   `yaml:"dayOfWeek"`        // sunday..saturday, default "monday"
	HourUTC          *int     `yaml:"hourUtc"`          // 0..23, default 9 when nil
	PublicBaseURL    string   `yaml:"publicBaseUrl"`    // optional validated http/https base URL
	Workspaces       []string `yaml:"workspaces"`       // optional workspace allowlist; empty = all
	SkipIfNoChanges  *bool    `yaml:"skipIfNoChanges"`  // default true
	MaxAutoSnapshots int      `yaml:"maxAutoSnapshots"` // default 8, clamped [2, 12]
}

// SkipEmpty returns whether empty (zero-change) weekly digests should be skipped (defaults to true).
func (d DigestConfig) SkipEmpty() bool {
	if d.SkipIfNoChanges == nil {
		return true
	}
	return *d.SkipIfNoChanges
}

// EffectiveMaxAutoSnapshots returns the bounded auto-digest snapshot retention count (default 8, clamped [2, 12]).
func (d DigestConfig) EffectiveMaxAutoSnapshots() int {
	if d.MaxAutoSnapshots <= 0 {
		return 8
	}
	if d.MaxAutoSnapshots < 2 {
		return 2
	}
	if d.MaxAutoSnapshots > 12 {
		return 12
	}
	return d.MaxAutoSnapshots
}

// ParseWeekday parses DayOfWeek (case-insensitive, default Monday when empty).
func (d DigestConfig) ParseWeekday() (time.Weekday, error) {
	switch strings.ToLower(strings.TrimSpace(d.DayOfWeek)) {
	case "", "monday":
		return time.Monday, nil
	case "tuesday":
		return time.Tuesday, nil
	case "wednesday":
		return time.Wednesday, nil
	case "thursday":
		return time.Thursday, nil
	case "friday":
		return time.Friday, nil
	case "saturday":
		return time.Saturday, nil
	case "sunday":
		return time.Sunday, nil
	default:
		return time.Monday, fmt.Errorf("invalid notifications.digest.dayOfWeek %q (expected sunday..saturday)", d.DayOfWeek)
	}
}

// EffectiveHourUTC returns the configured UTC hour (default 9 when nil, clamped to [0, 23]).
func (d DigestConfig) EffectiveHourUTC() int {
	if d.HourUTC == nil {
		return 9
	}
	h := *d.HourUTC
	if h < 0 {
		return 0
	}
	if h > 23 {
		return 23
	}
	return h
}

// SecurityConfig controls CORS, embed iframe allowlist, rate limiting, and secret file overrides.
type SecurityConfig struct {
	CORSAllowedOrigins  []string `yaml:"corsAllowedOrigins"`
	EmbedAllowedOrigins []string `yaml:"embedAllowedOrigins"`
	RateLimitRPS        float64  `yaml:"rateLimitRps"`
	RateLimitBurst      int      `yaml:"rateLimitBurst"`
	OTLPRateLimitRPS    float64  `yaml:"otlpRateLimitRps"`
	OTLPRateLimitBurst  int      `yaml:"otlpRateLimitBurst"`
	JWTSecretFile       string   `yaml:"jwtSecretFile"`
	MetricsAddr         string   `yaml:"metricsAddr"`
}

// RetentionConfig configures automatic TTL cleanup of stale nodes, snapshots, and audit logs.
type RetentionConfig struct {
	NodeTTL       string `yaml:"nodeTtl"`       // e.g. "168h" (7d); empty disables
	SnapshotTTL   string `yaml:"snapshotTtl"`   // e.g. "720h" (30d); empty disables
	AuditTTL      string `yaml:"auditTtl"`      // e.g. "2160h" (90d); empty disables
	CleanupPeriod string `yaml:"cleanupPeriod"` // default "1h"
}

// OTLPConfig configures the OTLP/gRPC listener and in-memory batch aggregator.
type OTLPConfig struct {
	GRPCAddr      string `yaml:"grpcAddr"`      // e.g. ":4317" (empty disables gRPC listener)
	FlushInterval string `yaml:"flushInterval"` // default "3s"
	MaxPending    int    `yaml:"maxPending"`    // default 500
}

type ScrapeConfig struct {
	Interval   string             `yaml:"interval"`
	Kafka      []KafkaTarget      `yaml:"kafka"`
	RabbitMQ   []RabbitMQTarget   `yaml:"rabbitmq"`
	Postgres   []PostgresTarget   `yaml:"postgres"`
	Docker     []DockerTarget     `yaml:"docker"`
	Kubernetes []KubernetesTarget `yaml:"kubernetes"`
	Cloud      []CloudTarget      `yaml:"cloud"`
}

type CloudTarget struct {
	Name      string `yaml:"name"`
	Provider  string `yaml:"provider"` // aws | gcp | azure
	Endpoint  string `yaml:"endpoint"`
	Token     string `yaml:"token"`
	TokenFile string `yaml:"tokenFile"`
}

type KafkaTarget struct {
	Name                  string   `yaml:"name"`
	Brokers               []string `yaml:"brokers"`
	ExcludeInternal       *bool    `yaml:"excludeInternal"`
	TLS                   bool     `yaml:"tls"`
	TLSInsecureSkipVerify bool     `yaml:"tlsInsecureSkipVerify"`
	TLSRootCert           string   `yaml:"tlsRootCert"`
	SASLMechanism         string   `yaml:"saslMechanism"`
	SASLUsername          string   `yaml:"saslUsername"`
	SASLPassword          string   `yaml:"saslPassword"`
	SASLPasswordFile      string   `yaml:"saslPasswordFile"`
}

type RabbitMQTarget struct {
	Name          string `yaml:"name"`
	ManagementURL string `yaml:"managementUrl"`
	Username      string `yaml:"username"`
	Password      string `yaml:"password"`
	PasswordFile  string `yaml:"passwordFile"`
	VHost         string `yaml:"vhost"`
}

type PostgresTarget struct {
	Name         string   `yaml:"name"`
	Host         string   `yaml:"host"`
	Port         int      `yaml:"port"`
	Database     string   `yaml:"database"`
	User         string   `yaml:"user"`
	Password     string   `yaml:"password"`
	PasswordFile string   `yaml:"passwordFile"`
	SSLMode      string   `yaml:"sslMode"`
	SSLRootCert  string   `yaml:"sslRootCert"`
	Schemas      []string `yaml:"schemas"`
}

type DockerTarget struct {
	Name string `yaml:"name"`
	Host string `yaml:"host"` // e.g. unix:///var/run/docker.sock or http://127.0.0.1:2375
}

type KubernetesTarget struct {
	Name          string   `yaml:"name"`
	APIServer     string   `yaml:"apiServer"`     // optional; defaults to in-cluster https://kubernetes.default.svc
	Token         string   `yaml:"token"`         // optional; defaults to ServiceAccount token
	TokenFile     string   `yaml:"tokenFile"`     // optional override for ServiceAccount token path
	CAFile        string   `yaml:"caFile"`        // optional cluster CA cert path
	InsecureSkip  bool     `yaml:"insecureSkip"`  // optional TLS skip for dev clusters
	Namespaces    []string `yaml:"namespaces"`    // empty = ["default"]
}

// ParseInterval returns the configured scrape interval (defaults to 60s, minimum 5s).
func (c ScrapeConfig) ParseInterval() time.Duration {
	if strings.TrimSpace(c.Interval) == "" {
		return 60 * time.Second
	}
	d, err := time.ParseDuration(c.Interval)
	if err != nil || d < 5*time.Second {
		return 60 * time.Second
	}
	return d
}

// HasTargets returns true if at least one pull scraper target is configured.
func (c ScrapeConfig) HasTargets() bool {
	return len(c.Kafka)+len(c.RabbitMQ)+len(c.Postgres)+len(c.Docker)+len(c.Kubernetes)+len(c.Cloud) > 0
}

// LoadFile reads and parses atlas.yaml with ${ENV_VAR} expansion.
func LoadFile(path string) (AtlasConfig, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return AtlasConfig{}, fmt.Errorf("read config %s: %w", path, err)
	}
	return Parse(raw)
}

// Parse unmarshals YAML bytes into AtlasConfig with ${ENV_VAR} and *_file secret resolution.
func Parse(data []byte) (AtlasConfig, error) {
	expanded := os.ExpandEnv(string(data))
	var cfg AtlasConfig
	if err := yaml.Unmarshal([]byte(expanded), &cfg); err != nil {
		return AtlasConfig{}, fmt.Errorf("parse atlas.yaml: %w", err)
	}
	if cfg.Security.JWTSecretFile != "" && cfg.Auth.JWTSecret == "" {
		secret, err := readSecretFile(cfg.Security.JWTSecretFile)
		if err != nil {
			return AtlasConfig{}, fmt.Errorf("read security.jwtSecretFile: %w", err)
		}
		cfg.Auth.JWTSecret = secret
	}
	if cfg.Connect.EncryptionKeyFile != "" && cfg.Connect.EncryptionKey == "" {
		secret, err := readSecretFile(cfg.Connect.EncryptionKeyFile)
		if err != nil {
			return AtlasConfig{}, fmt.Errorf("read connect.encryptionKeyFile: %w", err)
		}
		cfg.Connect.EncryptionKey = secret
	}
	for i := range cfg.Scrape.RabbitMQ {
		if cfg.Scrape.RabbitMQ[i].PasswordFile != "" && cfg.Scrape.RabbitMQ[i].Password == "" {
			secret, err := readSecretFile(cfg.Scrape.RabbitMQ[i].PasswordFile)
			if err != nil {
				return AtlasConfig{}, fmt.Errorf("read rabbitmq[%d].passwordFile: %w", i, err)
			}
			cfg.Scrape.RabbitMQ[i].Password = secret
		}
	}
	for i := range cfg.Scrape.Kafka {
		if cfg.Scrape.Kafka[i].SASLPasswordFile != "" && cfg.Scrape.Kafka[i].SASLPassword == "" {
			secret, err := readSecretFile(cfg.Scrape.Kafka[i].SASLPasswordFile)
			if err != nil {
				return AtlasConfig{}, fmt.Errorf("read kafka[%d].saslPasswordFile: %w", i, err)
			}
			cfg.Scrape.Kafka[i].SASLPassword = secret
		}
	}
	for i := range cfg.Scrape.Postgres {
		if cfg.Scrape.Postgres[i].Port == 0 {
			cfg.Scrape.Postgres[i].Port = 5432
		}
		if len(cfg.Scrape.Postgres[i].Schemas) == 0 {
			cfg.Scrape.Postgres[i].Schemas = []string{"public"}
		}
		if cfg.Scrape.Postgres[i].PasswordFile != "" && cfg.Scrape.Postgres[i].Password == "" {
			secret, err := readSecretFile(cfg.Scrape.Postgres[i].PasswordFile)
			if err != nil {
				return AtlasConfig{}, fmt.Errorf("read postgres[%d].passwordFile: %w", i, err)
			}
			cfg.Scrape.Postgres[i].Password = secret
		}
	}
	if cfg.Auth.LocalAuth.SessionTTL == "" {
		cfg.Auth.LocalAuth.SessionTTL = "168h"
	}
	if cfg.Auth.LocalAuth.IdleTTL == "" {
		cfg.Auth.LocalAuth.IdleTTL = "24h"
	}
	if cfg.Auth.LocalAuth.InviteTTL == "" {
		cfg.Auth.LocalAuth.InviteTTL = "72h"
	}
	if cfg.Auth.LocalAuth.CookieSecure == "" {
		cfg.Auth.LocalAuth.CookieSecure = "auto"
	}
	normalizedBaseURL, err := domain.ValidatePublicBaseURL(cfg.Notifications.Digest.PublicBaseURL)
	if err != nil {
		return AtlasConfig{}, fmt.Errorf("invalid notifications.digest.publicBaseUrl: %w", err)
	}
	cfg.Notifications.Digest.PublicBaseURL = normalizedBaseURL
	if strings.TrimSpace(cfg.Notifications.Digest.DayOfWeek) != "" {
		if _, err := cfg.Notifications.Digest.ParseWeekday(); err != nil {
			return AtlasConfig{}, err
		}
	}
	if cfg.Notifications.Digest.HourUTC != nil {
		if *cfg.Notifications.Digest.HourUTC < 0 || *cfg.Notifications.Digest.HourUTC > 23 {
			return AtlasConfig{}, fmt.Errorf("invalid notifications.digest.hourUtc %d (expected 0..23)", *cfg.Notifications.Digest.HourUTC)
		}
	}
	return cfg, nil
}

// ParseRetentionPolicy converts string durations from RetentionConfig into a domain.RetentionPolicy.
func (r RetentionConfig) ParseRetentionPolicy() domain.RetentionPolicy {
	var p domain.RetentionPolicy
	if d, err := time.ParseDuration(strings.TrimSpace(r.NodeTTL)); err == nil && d > 0 {
		p.NodeTTL = d
	}
	if d, err := time.ParseDuration(strings.TrimSpace(r.SnapshotTTL)); err == nil && d > 0 {
		p.SnapshotTTL = d
	}
	if d, err := time.ParseDuration(strings.TrimSpace(r.AuditTTL)); err == nil && d > 0 {
		p.AuditTTL = d
	}
	if d, err := time.ParseDuration(strings.TrimSpace(r.CleanupPeriod)); err == nil && d >= time.Minute {
		p.CleanupPeriod = d
	} else {
		p.CleanupPeriod = time.Hour
	}
	return p
}

// ParseFlushInterval returns the configured OTLP batch flush interval (default 3s).
func (o OTLPConfig) ParseFlushInterval() time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(o.FlushInterval)); err == nil && d >= 100*time.Millisecond {
		return d
	}
	return 3 * time.Second
}

func readSecretFile(path string) (string, error) {
	raw, err := os.ReadFile(strings.TrimSpace(path))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}
