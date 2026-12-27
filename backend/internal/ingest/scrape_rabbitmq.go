package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
)

const maxRabbitMQResponseBytes = 4 << 20 // 4 MiB

// RabbitMQScraper inspects queues and exchanges via the read-only RabbitMQ Management HTTP API.
type RabbitMQScraper struct {
	TargetName    string
	ManagementURL string
	Username      string
	Password      string
	VHost         string
	Client        *http.Client
}

func (s *RabbitMQScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "RabbitMQ"
}

func (s *RabbitMQScraper) Kind() string { return "rabbitmq" }

type rmqQueue struct {
	Name  string `json:"name"`
	VHost string `json:"vhost"`
}

type rmqExchange struct {
	Name     string `json:"name"`
	VHost    string `json:"vhost"`
	Type     string `json:"type"`
	Internal bool   `json:"internal"`
}

func (s *RabbitMQScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	base := strings.TrimRight(strings.TrimSpace(s.ManagementURL), "/")
	if base == "" {
		return domain.IngestBatch{}, fmt.Errorf("rabbitmq managementUrl is empty")
	}
	client := s.Client
	if client == nil {
		client = netguard.NewHTTPClient(
			netguard.Policy{AllowPrivateNetworks: true, AllowLoopback: true},
			netguard.HTTPClientOptions{
				Timeout:        8 * time.Second,
				MaxRedirects:   0,
				AllowedSchemes: []string{"http", "https"},
			},
		)
	}

	vhostSegment := ""
	if s.VHost != "" {
		if s.VHost == "." || s.VHost == ".." {
			return domain.IngestBatch{}, fmt.Errorf("invalid rabbitmq vhost %q", s.VHost)
		}
		vhostSegment = "/" + url.PathEscape(s.VHost)
	}

	var queues []rmqQueue
	if err := s.getJSON(ctx, client, base+"/api/queues"+vhostSegment, &queues); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("rabbitmq list queues: %w", err)
	}

	var exchanges []rmqExchange
	// Exchanges are best-effort; queues are the primary resource.
	_ = s.getJSON(ctx, client, base+"/api/exchanges"+vhostSegment, &exchanges)

	containerID, containerName := CanonicalBrokerOrCacheContainer(domain.ContainerRabbitMQ, s.TargetName)
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: containerName,
				Kind: domain.ContainerRabbitMQ,
			},
		},
	}

	seen := make(map[string]bool)
	for _, q := range queues {
		name := strings.TrimSpace(q.Name)
		if name == "" || strings.HasPrefix(name, "amq.") {
			continue
		}
		resID := CanonicalResourceID(containerID, name)
		if seen[resID] {
			continue
		}
		seen[resID] = true
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          resID,
			ContainerID: containerID,
			Name:        name,
			Kind:        domain.ResourceQueue,
		})
	}

	for _, ex := range exchanges {
		name := strings.TrimSpace(ex.Name)
		if name == "" || ex.Internal || strings.HasPrefix(name, "amq.") {
			continue
		}
		resID := CanonicalResourceID(containerID, name)
		if seen[resID] {
			continue
		}
		seen[resID] = true
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          resID,
			ContainerID: containerID,
			Name:        name,
			Kind:        domain.ResourceTopic,
		})
	}

	return batch, nil
}

func (s *RabbitMQScraper) getJSON(ctx context.Context, client *http.Client, endpoint string, target any) error {
	safeEndpoint := sanitizeScrapeText(endpoint)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return fmt.Errorf("build rabbitmq request for %s: %s", safeEndpoint, sanitizeScrapeText(err.Error()))
	}
	if s.Username != "" {
		req.SetBasicAuth(s.Username, s.Password)
	}
	resp, err := client.Do(req)
	if err != nil {
		var blockedErr *netguard.BlockedError
		if errors.As(err, &blockedErr) {
			return fmt.Errorf("rabbitmq request %s failed: %w", safeEndpoint, blockedErr)
		}
		return fmt.Errorf("rabbitmq request %s failed: %s", safeEndpoint, sanitizeScrapeText(err.Error()))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("unexpected status %d from %s", resp.StatusCode, safeEndpoint)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxRabbitMQResponseBytes+1))
	if err != nil {
		return fmt.Errorf("read rabbitmq response from %s: %s", safeEndpoint, sanitizeScrapeText(err.Error()))
	}
	if len(raw) > maxRabbitMQResponseBytes {
		return fmt.Errorf("rabbitmq response from %s exceeded %d byte limit", safeEndpoint, maxRabbitMQResponseBytes)
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("decode rabbitmq response from %s: %s", safeEndpoint, sanitizeScrapeText(err.Error()))
	}
	return nil
}
