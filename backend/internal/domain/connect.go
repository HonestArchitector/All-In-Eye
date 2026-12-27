package domain

import "time"

// ScrapeTargetConfig stores non-secret connection fields for a manually attached infrastructure source.
type ScrapeTargetConfig struct {
	Host            string   `json:"host,omitempty"`
	Port            int      `json:"port,omitempty"`
	Database        string   `json:"database,omitempty"`
	Username        string   `json:"username,omitempty"`
	SSLMode         string   `json:"sslMode,omitempty"`
	ManagementURL   string   `json:"managementUrl,omitempty"`
	VHost           string   `json:"vhost,omitempty"`
	Brokers         []string `json:"brokers,omitempty"`
	ExcludeInternal *bool    `json:"excludeInternal,omitempty"`
	Schemas         []string `json:"schemas,omitempty"`
	TLS             bool     `json:"tls,omitempty"`
	SASLMechanism   string   `json:"saslMechanism,omitempty"`
}

// ScrapeTarget represents a persisted infrastructure scrape target attached via + Connect.
// SecretEnc is never serialized to JSON responses.
type ScrapeTarget struct {
	ID                  string             `json:"id"`
	WorkspaceID         string             `json:"workspaceId"`
	Name                string             `json:"name"`
	Kind                string             `json:"kind"` // "postgres" | "kafka" | "rabbitmq" | "redis"
	Endpoint            string             `json:"endpoint"`
	Config              ScrapeTargetConfig `json:"config"`
	HasSecret           bool               `json:"hasSecret"`
	SecretEnc           string             `json:"-"`
	CreatedBy           string             `json:"createdBy,omitempty"`
	CreatedAt           time.Time          `json:"createdAt"`
	LastRunAt           *time.Time         `json:"lastRunAt,omitempty"`
	LastSuccessAt       *time.Time         `json:"lastSuccessAt,omitempty"`
	LastError           string             `json:"lastError,omitempty"`
	DiscoveredResources int                `json:"discoveredResources"`
}
