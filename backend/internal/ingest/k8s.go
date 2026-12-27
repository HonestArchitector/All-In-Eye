package ingest

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	defaultInClusterAPI   = "https://kubernetes.default.svc"
	defaultInClusterToken = "/var/run/secrets/kubernetes.io/serviceaccount/token"
	defaultInClusterCA    = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
)

// KubernetesScraper pulls Deployments, StatefulSets, Services, and Ingresses from the Kubernetes API
// using pure Go stdlib net/http (zero client-go bloat).
type KubernetesScraper struct {
	TargetName   string
	APIServer    string
	Token        string
	TokenFile    string
	CAFile       string
	InsecureSkip bool
	Namespaces   []string
	HTTPClient   *http.Client // optional override for testing
}

func (k *KubernetesScraper) Name() string {
	if k.TargetName != "" {
		return "k8s:" + k.TargetName
	}
	return "k8s:cluster"
}

func (k *KubernetesScraper) Kind() string {
	return "kubernetes"
}

func (k *KubernetesScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	apiServer := strings.TrimRight(strings.TrimSpace(k.APIServer), "/")
	if apiServer == "" {
		apiServer = defaultInClusterAPI
	}
	token := strings.TrimSpace(k.Token)
	if token == "" {
		tokenFile := k.TokenFile
		if tokenFile == "" {
			tokenFile = defaultInClusterToken
		}
		if raw, err := os.ReadFile(tokenFile); err == nil {
			token = strings.TrimSpace(string(raw))
		}
	}

	client, err := k.buildHTTPClient()
	if err != nil {
		return domain.IngestBatch{}, err
	}

	namespaces := k.Namespaces
	if len(namespaces) == 0 {
		namespaces = []string{"default"}
	}

	var manifests []k8sObject
	for _, ns := range namespaces {
		ns = strings.TrimSpace(ns)
		if ns == "" {
			continue
		}
		for _, ep := range []string{
			fmt.Sprintf("%s/apis/apps/v1/namespaces/%s/deployments", apiServer, ns),
			fmt.Sprintf("%s/apis/apps/v1/namespaces/%s/statefulsets", apiServer, ns),
			fmt.Sprintf("%s/api/v1/namespaces/%s/services", apiServer, ns),
			fmt.Sprintf("%s/apis/networking.k8s.io/v1/namespaces/%s/ingresses", apiServer, ns),
		} {
			items, err := fetchK8sList(ctx, client, ep, token)
			if err != nil {
				return domain.IngestBatch{}, fmt.Errorf("k8s scrape %s: %w", ep, err)
			}
			manifests = append(manifests, items...)
		}
		// ConfigMaps are fetched best-effort for envFrom/valueFrom host resolution.
		// Live cluster Secrets are intentionally NOT fetched over the API (least privilege).
		if cmItems, err := fetchK8sList(ctx, client, fmt.Sprintf("%s/api/v1/namespaces/%s/configmaps", apiServer, ns), token); err == nil {
			manifests = append(manifests, cmItems...)
		}
	}

	return buildK8sBatch(manifests), nil
}

func (k *KubernetesScraper) buildHTTPClient() (*http.Client, error) {
	if k.HTTPClient != nil {
		return k.HTTPClient, nil
	}
	tlsCfg := &tls.Config{InsecureSkipVerify: k.InsecureSkip} //nolint:gosec // explicit opt-in for dev clusters
	caFile := k.CAFile
	if caFile == "" && k.APIServer == "" {
		caFile = defaultInClusterCA
	}
	if caFile != "" {
		if pemBytes, err := os.ReadFile(caFile); err == nil {
			pool := x509.NewCertPool()
			if pool.AppendCertsFromPEM(pemBytes) {
				tlsCfg.RootCAs = pool
			}
		}
	}
	return &http.Client{
		Timeout:   10 * time.Second,
		Transport: &http.Transport{TLSClientConfig: tlsCfg},
	}, nil
}

func fetchK8sList(ctx context.Context, client *http.Client, endpoint, token string) ([]k8sObject, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode == http.StatusForbidden && strings.HasSuffix(endpoint, "/configmaps")) {
		return nil, nil
	}
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var list struct {
		Kind  string      `json:"kind"`
		Items []k8sObject `json:"items"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&list); err != nil {
		return nil, err
	}
	itemKind := strings.TrimSuffix(list.Kind, "List")
	for i := range list.Items {
		if list.Items[i].Kind == "" {
			list.Items[i].Kind = itemKind
		}
	}
	return list.Items, nil
}

// ParseKubernetesYAML parses a single- or multi-document Kubernetes YAML manifest
// (Deployments, StatefulSets, Services, Ingresses) into a normalized IngestBatch.
func ParseKubernetesYAML(data []byte) (domain.IngestBatch, error) {
	if err := validateYAMLPayload(data, true); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("parse kubernetes yaml: %w", err)
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	var objects []k8sObject
	for {
		var obj k8sObject
		err := dec.Decode(&obj)
		if err == io.EOF {
			break
		}
		if err != nil {
			return domain.IngestBatch{}, fmt.Errorf("parse kubernetes yaml: %w", err)
		}
		if len(obj.Kind) >= 4 && strings.EqualFold(obj.Kind[len(obj.Kind)-4:], "list") {
			itemKind := obj.Kind[:len(obj.Kind)-4]
			for _, item := range obj.Items {
				if item.Kind == "" {
					item.Kind = itemKind
				}
				if item.Kind != "" && item.Metadata.Name != "" {
					objects = append(objects, item)
				}
			}
			continue
		}
		if obj.Kind != "" && obj.Metadata.Name != "" {
			objects = append(objects, obj)
		}
	}
	if len(objects) == 0 {
		return domain.IngestBatch{}, fmt.Errorf("no valid kubernetes manifests found")
	}
	return buildK8sBatch(objects), nil
}

type k8sObject struct {
	Kind       string            `json:"kind" yaml:"kind"`
	Metadata   k8sMetadata       `json:"metadata" yaml:"metadata"`
	Spec       k8sSpec           `json:"spec" yaml:"spec"`
	Status     k8sStatus         `json:"status" yaml:"status"`
	Items      []k8sObject       `json:"items,omitempty" yaml:"items,omitempty"`
	Data       map[string]string `json:"data,omitempty" yaml:"data,omitempty"`
	StringData map[string]string `json:"stringData,omitempty" yaml:"stringData,omitempty"`
}

type k8sMetadata struct {
	Name        string            `json:"name" yaml:"name"`
	Namespace   string            `json:"namespace" yaml:"namespace"`
	Labels      map[string]string `json:"labels" yaml:"labels"`
	Annotations map[string]string `json:"annotations" yaml:"annotations"`
}

type k8sSpec struct {
	Replicas *int           `json:"replicas" yaml:"replicas"`
	Template k8sPodTemplate `json:"template" yaml:"template"`
	Rules    []k8sIngRule   `json:"rules" yaml:"rules"`
}

type k8sStatus struct {
	ReadyReplicas int `json:"readyReplicas" yaml:"readyReplicas"`
}

type k8sPodTemplate struct {
	Spec k8sPodSpec `json:"spec" yaml:"spec"`
}

type k8sPodSpec struct {
	Containers []k8sContainer `json:"containers" yaml:"containers"`
}

type k8sContainer struct {
	Name    string             `json:"name" yaml:"name"`
	Image   string             `json:"image" yaml:"image"`
	Env     []k8sEnvVar        `json:"env" yaml:"env"`
	EnvFrom []k8sEnvFromSource `json:"envFrom,omitempty" yaml:"envFrom,omitempty"`
}

type k8sEnvVar struct {
	Name      string           `json:"name" yaml:"name"`
	Value     string           `json:"value" yaml:"value"`
	ValueFrom *k8sEnvVarSource `json:"valueFrom,omitempty" yaml:"valueFrom,omitempty"`
}

type k8sEnvFromSource struct {
	ConfigMapRef *k8sLocalObjectRef `json:"configMapRef,omitempty" yaml:"configMapRef,omitempty"`
	SecretRef    *k8sLocalObjectRef `json:"secretRef,omitempty" yaml:"secretRef,omitempty"`
}

type k8sEnvVarSource struct {
	ConfigMapKeyRef *k8sKeyRef `json:"configMapKeyRef,omitempty" yaml:"configMapKeyRef,omitempty"`
	SecretKeyRef    *k8sKeyRef `json:"secretKeyRef,omitempty" yaml:"secretKeyRef,omitempty"`
}

type k8sLocalObjectRef struct {
	Name string `json:"name" yaml:"name"`
}

type k8sKeyRef struct {
	Name string `json:"name" yaml:"name"`
	Key  string `json:"key" yaml:"key"`
}

type k8sIngRule struct {
	Host string         `json:"host" yaml:"host"`
	HTTP *k8sIngRuleVal `json:"http" yaml:"http"`
}

type k8sIngRuleVal struct {
	Paths []k8sIngPath `json:"paths" yaml:"paths"`
}

type k8sIngPath struct {
	Path    string        `json:"path" yaml:"path"`
	Backend k8sIngBackend `json:"backend" yaml:"backend"`
}

type k8sIngBackend struct {
	Service *k8sIngServiceRef `json:"service" yaml:"service"`
}

type k8sIngServiceRef struct {
	Name string `json:"name" yaml:"name"`
}

func buildK8sBatch(objects []k8sObject) domain.IngestBatch {
	now := time.Now().UTC()
	services := make(map[string]domain.Service)
	containers := make(map[string]domain.Container)
	edges := make(map[string]domain.Edge)
	nameToNodeID := make(map[string]string)
	nameToKind := make(map[string]domain.ContainerKind)
	workloadEnvs := make(map[string][]k8sEnvVar)

	// Pass 0: index ConfigMaps and YAML-supplied Secrets strictly in memory for envFrom/valueFrom
	// host resolution. Raw values are never persisted or emitted into edge operations/protocols.
	configMaps, secrets := indexK8sEnvSources(objects)

	// Pass 1: classify Deployments and StatefulSets into services vs infrastructure containers.
	for _, obj := range objects {
		kind := strings.ToLower(obj.Kind)
		if kind != "deployment" && kind != "statefulset" {
			continue
		}
		name := obj.Metadata.Name
		if name == "" {
			continue
		}

		var infraKind domain.ContainerKind
		var allEnv []k8sEnvVar
		for _, c := range obj.Spec.Template.Spec.Containers {
			if k, ok := detectInfraImage(c.Image); ok {
				infraKind = k
			}
			allEnv = append(allEnv, resolveK8sContainerEnv(c, obj.Metadata.Namespace, configMaps, secrets)...)
		}
		if infraKind == "" {
			if k, ok := detectInfraImage(name); ok {
				infraKind = k
			}
		}

		if infraKind != "" {
			cID := SlugifyID("container", string(infraKind))
			containers[cID] = domain.Container{
				ID:   cID,
				Name: displayContainerName(infraKind, name),
				Kind: infraKind,
			}
			nameToNodeID[strings.ToLower(name)] = cID
			nameToKind[strings.ToLower(name)] = infraKind
			continue
		}

		svcID := SlugifyID("svc", name)
		owner := firstNonEmpty(
			SanitizeOwner(obj.Metadata.Annotations["aine.dev/owner"]),
			SanitizeOwner(obj.Metadata.Labels["aine.dev/owner"]),
			SanitizeOwner(obj.Metadata.Labels["owner"]),
			SanitizeOwner(obj.Metadata.Labels["team"]),
			SanitizeOwner(obj.Metadata.Labels["app.kubernetes.io/part-of"]),
			obj.Metadata.Namespace,
		)
		health := "Healthy"
		if obj.Spec.Replicas != nil && *obj.Spec.Replicas > 0 && obj.Status.ReadyReplicas == 0 && obj.Status.ReadyReplicas != *obj.Spec.Replicas {
			// Only mark degraded when live API status explicitly reports 0 ready replicas
			if obj.Status.ReadyReplicas == 0 && len(obj.Metadata.Labels) > 0 {
				health = "Healthy"
			}
		}
		if obj.Spec.Replicas != nil && *obj.Spec.Replicas > 0 && obj.Status.ReadyReplicas > 0 && obj.Status.ReadyReplicas < *obj.Spec.Replicas {
			health = "Degraded"
		}
		domainName := firstNonEmpty(
			obj.Metadata.Annotations["aine.dev/domain"],
			obj.Metadata.Labels["aine.dev/domain"],
			obj.Metadata.Namespace,
		)
		var catalog *domain.ServiceCatalog
		if len(obj.Metadata.Annotations) > 0 {
			cat := domain.ServiceCatalog{
				Description:  obj.Metadata.Annotations["aine.dev/description"],
				Tier:         obj.Metadata.Annotations["aine.dev/tier"],
				RepoURL:      sanitizeExternalURL(stripBackstageURLPrefix(firstNonEmpty(obj.Metadata.Annotations["aine.dev/repo"], obj.Metadata.Annotations["backstage.io/source-location"]))),
				RunbookURL:   sanitizeExternalURL(obj.Metadata.Annotations["aine.dev/runbook"]),
				DashboardURL: sanitizeExternalURL(obj.Metadata.Annotations["aine.dev/dashboard"]),
				OnCall:       obj.Metadata.Annotations["aine.dev/oncall"],
			}
			if cat != (domain.ServiceCatalog{}) {
				catalog = &cat
			}
		}
		services[svcID] = domain.Service{
			ID:       svcID,
			Name:     name,
			Owner:    owner,
			Domain:   domainName,
			Health:   health,
			Catalog:  catalog,
			Source:   domain.SourceK8s,
			LastSeen: now,
		}
		nameToNodeID[strings.ToLower(name)] = svcID
		workloadEnvs[svcID] = allEnv
	}

	// Pass 2: Kubernetes Services (register any standalone service not backed by a Deployment/StatefulSet in the list)
	for _, obj := range objects {
		if strings.ToLower(obj.Kind) != "service" {
			continue
		}
		name := obj.Metadata.Name
		if name == "" || name == "kubernetes" {
			continue
		}
		lower := strings.ToLower(name)
		if _, exists := nameToNodeID[lower]; exists {
			continue
		}
		if infraKind, ok := detectInfraImage(name); ok {
			cID := SlugifyID("container", string(infraKind))
			containers[cID] = domain.Container{
				ID:   cID,
				Name: displayContainerName(infraKind, name),
				Kind: infraKind,
			}
			nameToNodeID[lower] = cID
			nameToKind[lower] = infraKind
		} else {
			svcID := SlugifyID("svc", name)
			owner := firstNonEmpty(
				SanitizeOwner(obj.Metadata.Annotations["aine.dev/owner"]),
				extractOwnerFromLabels(obj.Metadata.Labels),
				SanitizeOwner(obj.Metadata.Namespace),
			)
			services[svcID] = domain.Service{
				ID:       svcID,
				Name:     name,
				Owner:    owner,
				Health:   "Healthy",
				Source:   domain.SourceK8s,
				LastSeen: now,
			}
			nameToNodeID[lower] = svcID
		}
	}

	// Pass 3: Infer edges from container environment variables pointing to other services/containers
	for svcID, envs := range workloadEnvs {
		for _, ev := range envs {
			if strings.TrimSpace(ev.Value) == "" {
				continue
			}
			for targetName, targetID := range nameToNodeID {
				if targetID == svcID {
					continue
				}
				if !envValueMatchesHost(ev.Value, targetName) {
					continue
				}
				edgeKind := domain.EdgeHTTP
				proto := "HTTP/REST"
				if cKind, isInfra := nameToKind[targetName]; isInfra {
					edgeKind = edgeKindForContainer(cKind)
					proto = displayContainerName(cKind, targetName)
				}
				addEdge(edges, svcID, targetID, edgeKind, proto, domain.DirectionOut, ev.Name, domain.SourceK8s, 0, false)
			}
		}
	}

	// Pass 4: Ingress routes -> backend services
	for _, obj := range objects {
		if strings.ToLower(obj.Kind) != "ingress" {
			continue
		}
		ingID := SlugifyID("svc", "ingress-"+obj.Metadata.Name)
		hasTarget := false
		for _, rule := range obj.Spec.Rules {
			if rule.HTTP == nil {
				continue
			}
			for _, p := range rule.HTTP.Paths {
				if p.Backend.Service == nil || p.Backend.Service.Name == "" {
					continue
				}
				targetName := strings.ToLower(p.Backend.Service.Name)
				targetID, ok := nameToNodeID[targetName]
				if !ok {
					targetID = SlugifyID("svc", p.Backend.Service.Name)
					services[targetID] = domain.Service{
						ID:       targetID,
						Name:     p.Backend.Service.Name,
						Owner:    obj.Metadata.Namespace,
						Health:   "Healthy",
						Source:   domain.SourceK8s,
						LastSeen: now,
					}
					nameToNodeID[targetName] = targetID
				}
				hasTarget = true
				op := firstNonEmpty(p.Path, "/")
				if rule.Host != "" {
					op = rule.Host + op
				}
				addEdge(edges, ingID, targetID, domain.EdgeHTTP, "Ingress/HTTP", domain.DirectionOut, op, domain.SourceK8s, 0, false)
			}
		}
		if hasTarget {
			services[ingID] = domain.Service{
				ID:       ingID,
				Name:     "Ingress: " + obj.Metadata.Name,
				Owner:    obj.Metadata.Namespace,
				Health:   "Healthy",
				Source:   domain.SourceK8s,
				LastSeen: now,
			}
		}
	}

	batch := domain.IngestBatch{
		Services:   make([]domain.Service, 0, len(services)),
		Containers: make([]domain.Container, 0, len(containers)),
		Edges:      make([]domain.Edge, 0, len(edges)),
	}
	for _, s := range services {
		batch.Services = append(batch.Services, s)
	}
	for _, c := range containers {
		batch.Containers = append(batch.Containers, c)
	}
	for _, e := range edges {
		batch.Edges = append(batch.Edges, e)
	}
	return batch
}

func detectInfraImage(raw string) (domain.ContainerKind, bool) {
	lower := strings.ToLower(raw)
	switch {
	case strings.Contains(lower, "postgres"):
		return domain.ContainerPostgres, true
	case strings.Contains(lower, "mysql") || strings.Contains(lower, "mariadb"):
		return domain.ContainerMySQL, true
	case strings.Contains(lower, "mongo"):
		return domain.ContainerMongoDB, true
	case strings.Contains(lower, "redis") || strings.Contains(lower, "valkey"):
		return domain.ContainerRedis, true
	case strings.Contains(lower, "kafka") || strings.Contains(lower, "redpanda"):
		return domain.ContainerKafka, true
	case strings.Contains(lower, "rabbitmq"):
		return domain.ContainerRabbitMQ, true
	default:
		return "", false
	}
}

func displayContainerName(kind domain.ContainerKind, fallback string) string {
	switch kind {
	case domain.ContainerPostgres:
		return "PostgreSQL"
	case domain.ContainerMySQL:
		return "MySQL"
	case domain.ContainerMongoDB:
		return "MongoDB"
	case domain.ContainerRedis:
		return "Redis"
	case domain.ContainerKafka:
		return "Kafka"
	case domain.ContainerRabbitMQ:
		return "RabbitMQ"
	default:
		return fallback
	}
}

func sanitizeExternalURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.HasPrefix(trimmed, "//") {
		return ""
	}
	for i := 0; i < len(trimmed); i++ {
		if trimmed[i] < 0x20 || trimmed[i] == 0x7f {
			return ""
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	return u.String()
}

type k8sRefKey struct {
	namespace string
	name      string
}

func indexK8sEnvSources(objects []k8sObject) (map[k8sRefKey]map[string]string, map[k8sRefKey]map[string]string) {
	configMaps := make(map[k8sRefKey]map[string]string)
	secrets := make(map[k8sRefKey]map[string]string)
	for _, obj := range objects {
		kind := strings.ToLower(obj.Kind)
		name := strings.TrimSpace(obj.Metadata.Name)
		if name == "" {
			continue
		}
		ns := strings.TrimSpace(obj.Metadata.Namespace)
		switch kind {
		case "configmap":
			if len(obj.Data) == 0 {
				continue
			}
			m := make(map[string]string, len(obj.Data))
			for k, v := range obj.Data {
				m[k] = v
			}
			configMaps[k8sRefKey{namespace: ns, name: name}] = m
			if ns != "" {
				if _, exists := configMaps[k8sRefKey{name: name}]; !exists {
					configMaps[k8sRefKey{name: name}] = m
				}
			}
		case "secret":
			if len(obj.Data) == 0 && len(obj.StringData) == 0 {
				continue
			}
			m := make(map[string]string, len(obj.Data)+len(obj.StringData))
			for k, v := range obj.Data {
				if decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(v)); err == nil {
					m[k] = string(decoded)
				}
			}
			for k, v := range obj.StringData {
				m[k] = v
			}
			if len(m) == 0 {
				continue
			}
			secrets[k8sRefKey{namespace: ns, name: name}] = m
			if ns != "" {
				if _, exists := secrets[k8sRefKey{name: name}]; !exists {
					secrets[k8sRefKey{name: name}] = m
				}
			}
		}
	}
	return configMaps, secrets
}

func lookupK8sEnvSource(store map[k8sRefKey]map[string]string, namespace, name string) (map[string]string, bool) {
	n := strings.TrimSpace(name)
	if n == "" {
		return nil, false
	}
	ns := strings.TrimSpace(namespace)
	if ns != "" {
		if m, ok := store[k8sRefKey{namespace: ns, name: n}]; ok {
			return m, true
		}
	}
	m, ok := store[k8sRefKey{name: n}]
	return m, ok
}

func resolveK8sContainerEnv(c k8sContainer, namespace string, configMaps, secrets map[k8sRefKey]map[string]string) []k8sEnvVar {
	var out []k8sEnvVar
	for _, ef := range c.EnvFrom {
		if ef.ConfigMapRef != nil {
			if m, ok := lookupK8sEnvSource(configMaps, namespace, ef.ConfigMapRef.Name); ok {
				for k, v := range m {
					out = append(out, k8sEnvVar{Name: k, Value: v})
				}
			}
		}
		if ef.SecretRef != nil {
			if m, ok := lookupK8sEnvSource(secrets, namespace, ef.SecretRef.Name); ok {
				for k, v := range m {
					out = append(out, k8sEnvVar{Name: k, Value: v})
				}
			}
		}
	}
	for _, ev := range c.Env {
		if ev.Value != "" {
			out = append(out, ev)
			continue
		}
		if ev.ValueFrom == nil {
			continue
		}
		if ref := ev.ValueFrom.ConfigMapKeyRef; ref != nil {
			if m, ok := lookupK8sEnvSource(configMaps, namespace, ref.Name); ok {
				if v, exists := m[ref.Key]; exists {
					out = append(out, k8sEnvVar{Name: ev.Name, Value: v})
				}
			}
		}
		if ref := ev.ValueFrom.SecretKeyRef; ref != nil {
			if m, ok := lookupK8sEnvSource(secrets, namespace, ref.Name); ok {
				if v, exists := m[ref.Key]; exists {
					out = append(out, k8sEnvVar{Name: ev.Name, Value: v})
				}
			}
		}
	}
	return out
}
