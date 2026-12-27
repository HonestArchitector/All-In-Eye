package ingest

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"gopkg.in/yaml.v3"
)

type composeFile struct {
	Services map[string]composeService `yaml:"services"`
}

type composeService struct {
	Image       string `yaml:"image"`
	DependsOn   any    `yaml:"depends_on"`
	Environment any    `yaml:"environment"`
	Labels      any    `yaml:"labels"`
}

// ParseCompose converts a docker-compose.yml payload into a normalized IngestBatch.
// Known infrastructure images become Containers; custom services become Services;
// depends_on and environment references become Edges.
func ParseCompose(data []byte) (domain.IngestBatch, error) {
	if err := validateYAMLPayload(data, false); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("parse docker-compose yaml: %w", err)
	}
	var cf composeFile
	if err := yaml.Unmarshal(data, &cf); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("parse docker-compose yaml: %w", err)
	}
	if len(cf.Services) == 0 {
		return domain.IngestBatch{}, fmt.Errorf("docker-compose file contains no services")
	}

	now := time.Now().UTC()
	names := make([]string, 0, len(cf.Services))
	for name := range cf.Services {
		names = append(names, name)
	}
	sort.Strings(names)

	containerByName := make(map[string]domain.Container)
	serviceByName := make(map[string]domain.Service)
	claimedContainers := make(map[string]bool)

	type pendingContainer struct {
		name string
		kind domain.ContainerKind
	}
	var pendingContainers []pendingContainer
	var batch domain.IngestBatch

	for _, name := range names {
		def := cf.Services[name]
		if kind, ok := detectContainerKind(name, def.Image); ok {
			pendingContainers = append(pendingContainers, pendingContainer{name: name, kind: kind})
		} else {
			labels := extractLabels(def.Labels)
			owner := extractOwnerFromLabels(labels)
			domainName := firstNonEmpty(labels["aine.dev/domain"], labels["domain"])
			catalog := extractCatalogFromLabels(labels)
			svc := domain.Service{
				ID:       SlugifyID("svc", name),
				Name:     name,
				Owner:    owner,
				Domain:   domainName,
				Catalog:  catalog,
				Source:   domain.SourceCompose,
				LastSeen: now,
			}
			serviceByName[name] = svc
			batch.Services = append(batch.Services, svc)
		}
	}

	// Claim exact canonical kind matches first (e.g. "postgres" before "db").
	resolvedContainerIDs := make(map[string]string, len(pendingContainers))
	for _, pc := range pendingContainers {
		if SlugifyID("container", pc.name) == SlugifyID("container", string(pc.kind)) {
			resolvedContainerIDs[pc.name] = canonicalContainerID(pc.name, pc.kind, claimedContainers)
		}
	}
	for _, pc := range pendingContainers {
		id, ok := resolvedContainerIDs[pc.name]
		if !ok {
			id = canonicalContainerID(pc.name, pc.kind, claimedContainers)
		}
		c := domain.Container{
			ID:   id,
			Name: formatDisplayName(pc.name, pc.kind),
			Kind: pc.kind,
		}
		containerByName[pc.name] = c
		batch.Containers = append(batch.Containers, c)
	}

	// Build edges from depends_on and environment references.
	seenEdges := make(map[string]struct{})
	for _, name := range names {
		svc, isCustom := serviceByName[name]
		if !isCustom {
			continue
		}
		def := cf.Services[name]
		targets := collectTargets(def, names, name)
		for _, targetName := range targets {
			if targetContainer, ok := containerByName[targetName]; ok {
				edgeKind := edgeKindForContainer(targetContainer.Kind)
				edgeID := SlugifyID("edge", svc.ID, targetContainer.ID)
				if _, exists := seenEdges[edgeID]; exists {
					continue
				}
				seenEdges[edgeID] = struct{}{}
				batch.Edges = append(batch.Edges, domain.Edge{
					ID:        edgeID,
					From:      svc.ID,
					To:        targetContainer.ID,
					Kind:      edgeKind,
					Direction: domain.DirectionOut,
					Count:     1,
					Source:    domain.SourceCompose,
				})
				continue
			}
			if targetSvc, ok := serviceByName[targetName]; ok {
				edgeID := SlugifyID("edge", svc.ID, targetSvc.ID)
				if _, exists := seenEdges[edgeID]; exists {
					continue
				}
				seenEdges[edgeID] = struct{}{}
				batch.Edges = append(batch.Edges, domain.Edge{
					ID:        edgeID,
					From:      svc.ID,
					To:        targetSvc.ID,
					Kind:      domain.EdgeHTTP,
					Direction: domain.DirectionOut,
					Count:     1,
					Source:    domain.SourceCompose,
				})
			}
		}
	}

	return batch, nil
}

var managementUIPatterns = []string{
	"kafka-ui",
	"kafdrop",
	"akhq",
	"redis-commander",
	"redisinsight",
	"pgadmin",
	"adminer",
	"mongo-express",
	"rabbitmq-management",
}

func isManagementUI(needle string) bool {
	for _, p := range managementUIPatterns {
		if strings.Contains(needle, p) {
			return true
		}
	}
	return false
}

func detectContainerKind(name, image string) (domain.ContainerKind, bool) {
	needle := strings.ToLower(image + " " + name)
	if isManagementUI(needle) {
		return "", false
	}
	switch {
	case strings.Contains(needle, "postgres") || strings.Contains(needle, "postgis") || strings.Contains(needle, "timescaledb"):
		return domain.ContainerPostgres, true
	case strings.Contains(needle, "mysql") || strings.Contains(needle, "mariadb"):
		return domain.ContainerMySQL, true
	case strings.Contains(needle, "mongo"):
		return domain.ContainerMongoDB, true
	case strings.Contains(needle, "redis") || strings.Contains(needle, "valkey") || strings.Contains(needle, "keydb"):
		return domain.ContainerRedis, true
	case strings.Contains(needle, "kafka") || strings.Contains(needle, "redpanda"):
		return domain.ContainerKafka, true
	case strings.Contains(needle, "rabbit") || strings.Contains(needle, "amqp"):
		return domain.ContainerRabbitMQ, true
	default:
		return "", false
	}
}

func isCanonicalContainerAlias(name string, kind domain.ContainerKind) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch kind {
	case domain.ContainerPostgres:
		return lower == "postgres" || lower == "postgresql" || lower == "db" || lower == "database" || lower == "pg"
	case domain.ContainerRedis:
		return lower == "redis" || lower == "cache" || lower == "valkey" || lower == "keydb"
	case domain.ContainerKafka:
		return lower == "kafka" || lower == "redpanda" || lower == "broker"
	case domain.ContainerRabbitMQ:
		return lower == "rabbitmq" || lower == "rabbit" || lower == "amqp"
	case domain.ContainerMySQL:
		return lower == "mysql" || lower == "mariadb"
	case domain.ContainerMongoDB:
		return lower == "mongo" || lower == "mongodb"
	default:
		return false
	}
}

func canonicalContainerID(name string, kind domain.ContainerKind, claimed map[string]bool) string {
	canonicalID := SlugifyID("container", string(kind))
	rawID := SlugifyID("container", name)

	chosen := rawID
	if isCanonicalContainerAlias(name, kind) && !claimed[canonicalID] {
		chosen = canonicalID
	} else if claimed[chosen] {
		for i := 2; ; i++ {
			candidate := fmt.Sprintf("%s-%d", rawID, i)
			if !claimed[candidate] {
				chosen = candidate
				break
			}
		}
	}
	if claimed != nil {
		claimed[chosen] = true
	}
	return chosen
}

func formatDisplayName(name string, kind domain.ContainerKind) string {
	if isCanonicalContainerAlias(name, kind) {
		switch kind {
		case domain.ContainerPostgres:
			return "PostgreSQL"
		case domain.ContainerRedis:
			return "Redis"
		case domain.ContainerKafka:
			return "Kafka"
		case domain.ContainerRabbitMQ:
			return "RabbitMQ"
		case domain.ContainerMySQL:
			return "MySQL"
		case domain.ContainerMongoDB:
			return "MongoDB"
		}
	}
	return name
}

func edgeKindForContainer(kind domain.ContainerKind) domain.EdgeKind {
	switch kind {
	case domain.ContainerPostgres, domain.ContainerMySQL, domain.ContainerMongoDB:
		return domain.EdgeDB
	case domain.ContainerRedis:
		return domain.EdgeCache
	case domain.ContainerKafka, domain.ContainerRabbitMQ:
		return domain.EdgeQueue
	default:
		return domain.EdgeDependsOn
	}
}

func collectTargets(def composeService, allNames []string, selfName string) []string {
	found := make(map[string]struct{})

	// 1. depends_on (either []string or map[string]any)
	switch v := def.DependsOn.(type) {
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s != selfName {
				found[s] = struct{}{}
			}
		}
	case map[string]any:
		for k := range v {
			if k != selfName {
				found[k] = struct{}{}
			}
		}
	}

	// 2. environment values mentioning another compose service hostname (e.g. "postgres://postgres:5432")
	envValues := extractEnvValues(def.Environment)
	for _, val := range envValues {
		for _, candidate := range allNames {
			if candidate == selfName {
				continue
			}
			if envValueMatchesHost(val, candidate) {
				found[candidate] = struct{}{}
			}
		}
	}

	out := make([]string, 0, len(found))
	for k := range found {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func envValueMatchesHost(rawValue, candidate string) bool {
	val := strings.ToLower(strings.TrimSpace(rawValue))
	cand := strings.ToLower(strings.TrimSpace(candidate))
	if val == "" || len(cand) < 2 {
		return false
	}
	if val == cand {
		return true
	}

	for offset := 0; offset <= len(val)-len(cand); {
		idx := strings.Index(val[offset:], cand)
		if idx < 0 {
			break
		}
		start := offset + idx
		end := start + len(cand)
		offset = start + 1

		// 1. URL authority: (://|@)<host>(<k8s-svc-suffix>)?(:<digits>)?([/?#,;\s)]|$)
		hasURLPrefix := (start >= 3 && val[start-3:start] == "://") || (start >= 1 && val[start-1] == '@')
		if hasURLPrefix {
			after := skipOptionalK8sSvcSuffix(val, end)
			if after < len(val) && val[after] == ':' {
				digitsStart := after + 1
				digitsEnd := digitsStart
				for digitsEnd < len(val) && val[digitsEnd] >= '0' && val[digitsEnd] <= '9' {
					digitsEnd++
				}
				if digitsEnd > digitsStart {
					after = digitsEnd
				}
			}
			if after == len(val) || isEnvHostEndDelim(val[after]) {
				return true
			}
		}

		// 2. Explicit K8s service FQDN or host:port bounded by delimiters
		hasHostStart := start == 0 || isEnvHostStartDelim(val[start-1])
		if hasHostStart {
			afterK8s := skipOptionalK8sSvcSuffix(val, end)
			if afterK8s > end {
				after := afterK8s
				if after < len(val) && val[after] == ':' {
					digitsStart := after + 1
					digitsEnd := digitsStart
					for digitsEnd < len(val) && val[digitsEnd] >= '0' && val[digitsEnd] <= '9' {
						digitsEnd++
					}
					if digitsEnd > digitsStart {
						after = digitsEnd
					}
				}
				if after == len(val) || isEnvHostEndDelim(val[after]) {
					return true
				}
			}
			if end < len(val) && val[end] == ':' {
				digitsStart := end + 1
				digitsEnd := digitsStart
				for digitsEnd < len(val) && val[digitsEnd] >= '0' && val[digitsEnd] <= '9' {
					digitsEnd++
				}
				if digitsEnd > digitsStart && (digitsEnd == len(val) || isEnvHostEndDelim(val[digitsEnd])) {
					return true
				}
			}
		}
	}
	return false
}

// skipOptionalK8sSvcSuffix advances past ".svc", ".svc.cluster.local",
// ".<namespace>.svc", or ".<namespace>.svc.cluster.local" immediately after a host token.
func skipOptionalK8sSvcSuffix(val string, pos int) int {
	if pos >= len(val) || val[pos] != '.' {
		return pos
	}
	rest := val[pos:]
	if strings.HasPrefix(rest, ".svc.cluster.local") {
		return pos + len(".svc.cluster.local")
	}
	if strings.HasPrefix(rest, ".svc") {
		after := pos + len(".svc")
		if after == len(val) || val[after] == ':' || isEnvHostEndDelim(val[after]) {
			return after
		}
	}
	// Handle ".<namespace>.svc(.cluster.local)?"
	dot2 := strings.IndexByte(rest[1:], '.')
	if dot2 > 0 {
		ns := rest[1 : 1+dot2]
		if isValidK8sLabel(ns) {
			tail := rest[1+dot2:]
			if strings.HasPrefix(tail, ".svc.cluster.local") {
				return pos + 1 + dot2 + len(".svc.cluster.local")
			}
			if strings.HasPrefix(tail, ".svc") {
				after := pos + 1 + dot2 + len(".svc")
				if after == len(val) || val[after] == ':' || isEnvHostEndDelim(val[after]) {
					return after
				}
			}
		}
	}
	return pos
}

func isValidK8sLabel(s string) bool {
	if s == "" || len(s) > 63 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '-' {
			return false
		}
	}
	return true
}

func isEnvHostStartDelim(b byte) bool {
	switch b {
	case ' ', '\t', '\r', '\n', ',', ';', '=', '@', '/', '(', '"', '\'':
		return true
	default:
		return false
	}
}

func isEnvHostEndDelim(b byte) bool {
	switch b {
	case '/', '?', '#', ',', ';', ' ', '\t', '\r', '\n', ')', '"', '\'':
		return true
	default:
		return false
	}
}

func extractEnvValues(env any) []string {
	var values []string
	switch v := env.(type) {
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok {
				if idx := strings.IndexByte(s, '='); idx >= 0 && idx+1 < len(s) {
					values = append(values, s[idx+1:])
				}
			}
		}
	case map[string]any:
		for _, val := range v {
			if val != nil {
				values = append(values, fmt.Sprint(val))
			}
		}
	}
	return values
}
