package domain

import "time"

const SchemaVersion = "1.0.0"

// Source describes how a node or edge was discovered.
type Source string

const (
	SourceCompose  Source = "compose"
	SourceOTLP     Source = "otlp"
	SourceBeyla    Source = "beyla"
	SourceK8s      Source = "k8s"
	SourceSnapshot Source = "snapshot"
	SourceScrape   Source = "scrape"
	SourceManual   Source = "manual"
)

// ContainerKind identifies the technology family of an infrastructure container.
type ContainerKind string

const (
	ContainerPostgres ContainerKind = "postgres"
	ContainerMySQL    ContainerKind = "mysql"
	ContainerMongoDB  ContainerKind = "mongodb"
	ContainerRedis    ContainerKind = "redis"
	ContainerKafka    ContainerKind = "kafka"
	ContainerRabbitMQ ContainerKind = "rabbitmq"
	ContainerHTTP     ContainerKind = "http"
	ContainerOther    ContainerKind = "other"
)

// ResourceKind identifies a logical resource inside an infrastructure container.
type ResourceKind string

const (
	ResourceTable    ResourceKind = "table"
	ResourceTopic    ResourceKind = "topic"
	ResourceQueue    ResourceKind = "queue"
	ResourceCache    ResourceKind = "cache"
	ResourceEndpoint ResourceKind = "endpoint"
	ResourceDatabase ResourceKind = "database"
)

// EdgeKind classifies a dependency between a service and a resource or another service.
type EdgeKind string

const (
	EdgeDB        EdgeKind = "db"
	EdgeCache     EdgeKind = "cache"
	EdgeQueue     EdgeKind = "queue"
	EdgeHTTP      EdgeKind = "http"
	EdgeDependsOn EdgeKind = "depends_on"
)

// EdgeDirection indicates data flow direction between From and To.
type EdgeDirection string

const (
	DirectionOut  EdgeDirection = "out"
	DirectionIn   EdgeDirection = "in"
	DirectionBoth EdgeDirection = "both"
)

// ServiceCatalog holds lightweight operational metadata for a service (from K8s annotations, compose labels, or facts.json).
type ServiceCatalog struct {
	Description  string `json:"description,omitempty"`
	Tier         string `json:"tier,omitempty"`
	RepoURL      string `json:"repoUrl,omitempty"`
	RunbookURL   string `json:"runbookUrl,omitempty"`
	DashboardURL string `json:"dashboardUrl,omitempty"`
	OnCall       string `json:"onCall,omitempty"`
}

type Service struct {
	ID              string          `json:"id"`
	Name            string          `json:"name"`
	Language        string          `json:"language,omitempty"`
	Owner           string          `json:"owner,omitempty"`
	OwnerLocked     bool            `json:"ownerLocked,omitempty"`
	Domain          string          `json:"domain,omitempty"`
	Health          string          `json:"health,omitempty"`
	AvgLatencyMs    float64         `json:"avgLatencyMs,omitempty"`
	Throughput      string          `json:"throughput,omitempty"`
	Catalog         *ServiceCatalog `json:"catalog,omitempty"`
	Source          Source          `json:"source"`
	HasSnapshot     bool            `json:"hasSnapshot"`
	SnapshotVersion string          `json:"snapshotVersion,omitempty"`
	LastSeen        time.Time       `json:"lastSeen"`
}

type Resource struct {
	ID            string       `json:"id"`
	ContainerID   string       `json:"containerId"`
	Name          string       `json:"name"`
	Kind          ResourceKind `json:"kind"`
	OwnerServices []string     `json:"ownerServices,omitempty"`
}

type Container struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Kind      ContainerKind `json:"kind"`
	Resources []Resource    `json:"resources"`
}

type Edge struct {
	ID           string        `json:"id"`
	From         string        `json:"from"`
	To           string        `json:"to"`
	Kind         EdgeKind      `json:"kind"`
	Protocol     string        `json:"protocol,omitempty"`
	Direction    EdgeDirection `json:"direction"`
	Operations   []string      `json:"operations,omitempty"`
	AvgLatencyMs float64       `json:"avgLatencyMs,omitempty"`
	P95LatencyMs float64       `json:"p95LatencyMs,omitempty"`
	ErrorCount   int64         `json:"errorCount,omitempty"`
	ErrorRate    float64       `json:"errorRate,omitempty"`
	RPS          float64       `json:"rps,omitempty"`
	Throughput   string        `json:"throughput,omitempty"`
	Count        int64         `json:"count"`
	Source       Source        `json:"source"`
}

// Topology is the full system graph returned to the Web UI (contracts/topology.schema.json).
type Topology struct {
	SchemaVersion string      `json:"schemaVersion"`
	Services      []Service   `json:"services"`
	Containers    []Container `json:"containers"`
	Edges         []Edge      `json:"edges"`
}

// IngestBatch is a normalized set of discovered entities ready to be persisted by a store.
type IngestBatch struct {
	Services   []Service
	Containers []Container
	Resources  []Resource
	Edges      []Edge
}

// NodePosition stores user-adjusted canvas coordinates.
type NodePosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// DraftOverlay stores an isolated editable board ("As-Is -> To-Be" plan) duplicated from live topology.
type DraftOverlay struct {
	ID             string                  `json:"id"`
	Name            string                  `json:"name"`
	Mode            string                  `json:"mode,omitempty"` // "fork" (default) | "blank"
	Status          BoardStatus             `json:"status,omitempty"`
	IsShared        bool                    `json:"isShared,omitempty"`
	ShareToken      string                  `json:"shareToken,omitempty"`
	ShareExpiresAt  *time.Time              `json:"shareExpiresAt,omitempty"`
	RemovedEdges    []string                `json:"removedEdges"`
	AddedContainers []DraftContainer        `json:"addedContainers,omitempty"`
	AddedNodes      []DraftNode             `json:"addedNodes"`
	AddedEdges      []DraftEdge             `json:"addedEdges"`
	Notes           []DraftNote             `json:"notes"`
	Comments        []BoardComment          `json:"comments,omitempty"`
	Positions       map[string]NodePosition `json:"positions,omitempty"`
	Revision        int                     `json:"revision,omitempty"`
	UpdatedAt       time.Time               `json:"updatedAt"`
}

type DraftContainer struct {
	ID   string  `json:"id"`
	Name string  `json:"name"`
	Kind string  `json:"kind"` // "postgres" | "mysql" | "mongodb" | "redis" | "kafka" | "rabbitmq" | "domain"
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
}

type DraftNode struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Kind        string  `json:"kind"` // "service" | "topic" | "table" | "cache"
	ContainerID string  `json:"containerId,omitempty"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
}

type DraftEdge struct {
	ID        string        `json:"id"`
	From      string        `json:"from"`
	To        string        `json:"to"`
	Label     string        `json:"label,omitempty"`
	Protocol  string        `json:"protocol,omitempty"`
	Direction EdgeDirection `json:"direction,omitempty"`
}

type DraftNote struct {
	ID   string  `json:"id"`
	Text string  `json:"text"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

// ServiceSnapshot holds the raw Iris facts.json uploaded from CI for a service.
type ServiceSnapshot struct {
	ServiceID string    `json:"serviceId"`
	Version   string    `json:"version"`
	Language  string    `json:"language"`
	FactsJSON []byte    `json:"facts"`
	UpdatedAt time.Time `json:"updatedAt"`
}
