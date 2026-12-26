package ingest

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const maxDockerResponseBytes = 16 << 20 // 16 MiB

// DockerScraper inspects running containers via the read-only Docker Engine API
// (unix:///var/run/docker.sock or http://host:2375).
type DockerScraper struct {
	TargetName string
	Host       string
	Client     *http.Client

	clientMu     sync.Mutex
	cachedHost   string
	cachedClient *http.Client
	cachedBase   string
}

func (s *DockerScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "Docker"
}

func (s *DockerScraper) Kind() string { return "docker" }

type dockerContainerSummary struct {
	ID     string            `json:"Id"`
	Names  []string          `json:"Names"`
	Image  string            `json:"Image"`
	State  string            `json:"State"`
	Labels map[string]string `json:"Labels"`
}

func (s *DockerScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	host := strings.TrimSpace(s.Host)
	if host == "" {
		host = "unix:///var/run/docker.sock"
	}

	client, baseURL := s.buildClient(host)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/containers/json", nil)
	if err != nil {
		return domain.IngestBatch{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return domain.IngestBatch{}, fmt.Errorf("docker list containers: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		return domain.IngestBatch{}, fmt.Errorf("docker API returned status %d", resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxDockerResponseBytes+1))
	if err != nil {
		return domain.IngestBatch{}, fmt.Errorf("read docker containers: %w", err)
	}
	if len(raw) > maxDockerResponseBytes {
		return domain.IngestBatch{}, fmt.Errorf("docker API response exceeded %d byte limit", maxDockerResponseBytes)
	}
	var containers []dockerContainerSummary
	if err := json.Unmarshal(raw, &containers); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("decode docker containers: %w", err)
	}

	now := time.Now().UTC()
	var batch domain.IngestBatch
	claimedContainers := make(map[string]bool)

	type pendingContainer struct {
		name string
		kind domain.ContainerKind
	}
	var pendingContainers []pendingContainer

	for _, c := range containers {
		name := cleanDockerName(c)
		if name == "" {
			continue
		}
		if kind, ok := detectContainerKind(name, c.Image); ok {
			pendingContainers = append(pendingContainers, pendingContainer{name: name, kind: kind})
		} else {
			health := "healthy"
			if c.State != "" && !strings.EqualFold(c.State, "running") {
				health = "degraded"
			}
			owner := extractOwnerFromLabels(c.Labels)
			domainName := firstNonEmpty(c.Labels["aine.dev/domain"], c.Labels["domain"])
			catalog := extractCatalogFromLabels(c.Labels)
			batch.Services = append(batch.Services, domain.Service{
				ID:       SlugifyID("svc", name),
				Name:     name,
				Owner:    owner,
				Domain:   domainName,
				Health:   health,
				Catalog:  catalog,
				Source:   domain.SourceScrape,
				LastSeen: now,
			})
		}
	}

	resolvedIDs := make([]string, len(pendingContainers))
	for i, pc := range pendingContainers {
		if SlugifyID("container", pc.name) == SlugifyID("container", string(pc.kind)) {
			resolvedIDs[i] = canonicalContainerID(pc.name, pc.kind, claimedContainers)
		}
	}
	for i, pc := range pendingContainers {
		id := resolvedIDs[i]
		if id == "" {
			id = canonicalContainerID(pc.name, pc.kind, claimedContainers)
		}
		batch.Containers = append(batch.Containers, domain.Container{
			ID:   id,
			Name: formatDisplayName(pc.name, pc.kind),
			Kind: pc.kind,
		})
	}

	return batch, nil
}

func (s *DockerScraper) buildClient(host string) (*http.Client, string) {
	if s.Client != nil {
		base := strings.TrimRight(host, "/")
		if strings.HasPrefix(base, "unix://") {
			base = "http://docker"
		}
		return s.Client, base
	}
	s.clientMu.Lock()
	defer s.clientMu.Unlock()
	if s.cachedClient != nil && s.cachedHost == host {
		return s.cachedClient, s.cachedBase
	}
	var client *http.Client
	var base string
	if strings.HasPrefix(host, "unix://") {
		sockPath := strings.TrimPrefix(host, "unix://")
		tr := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sockPath)
			},
		}
		client = &http.Client{Transport: tr, Timeout: 8 * time.Second}
		base = "http://docker"
	} else {
		base = strings.TrimRight(host, "/")
		if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
			base = "http://" + base
		}
		client = &http.Client{Timeout: 8 * time.Second}
	}
	s.cachedHost = host
	s.cachedClient = client
	s.cachedBase = base
	return client, base
}

func cleanDockerName(c dockerContainerSummary) string {
	if svc := c.Labels["com.docker.compose.service"]; svc != "" {
		return svc
	}
	if len(c.Names) > 0 {
		return strings.TrimPrefix(c.Names[0], "/")
	}
	return ""
}
