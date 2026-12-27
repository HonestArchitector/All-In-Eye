package ingest

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseKubernetesYAML(t *testing.T) {
	manifest := `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
  namespace: commerce
  labels:
    team: checkout
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: orders-api
          image: ghcr.io/acme/orders-api:1.4.0
          env:
            - name: DATABASE_URL
              value: postgres://orders:pass@orders-postgres:5432/orders
            - name: KAFKA_BROKERS
              value: kafka-broker:9092
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: orders-postgres
  namespace: commerce
spec:
  template:
    spec:
      containers:
        - name: postgres
          image: postgres:16-alpine
---
apiVersion: v1
kind: Service
metadata:
  name: kafka-broker
  namespace: commerce
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: public-gw
  namespace: commerce
spec:
  rules:
    - host: api.acme.io
      http:
        paths:
          - path: /orders
            backend:
              service:
                name: orders-api
`
	batch, err := ParseKubernetesYAML([]byte(manifest))
	if err != nil {
		t.Fatalf("ParseKubernetesYAML failed: %v", err)
	}
	if len(batch.Services) < 2 {
		t.Fatalf("expected orders-api and ingress services, got %+v", batch.Services)
	}
	if len(batch.Containers) != 2 {
		t.Fatalf("expected PostgreSQL and Kafka containers, got %+v", batch.Containers)
	}
	if len(batch.Edges) < 3 {
		t.Fatalf("expected at least 3 edges (ingress->orders, orders->postgres, orders->kafka), got %+v", batch.Edges)
	}
}

func TestKubernetesScraperHTTP(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-sa-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/apis/apps/v1/namespaces/prod/deployments":
			_, _ = w.Write([]byte(`{"kind":"DeploymentList","items":[{"metadata":{"name":"billing","namespace":"prod","labels":{"owner":"fintech"}},"spec":{"replicas":2,"template":{"spec":{"containers":[{"name":"app","image":"acme/billing:v2","env":[{"name":"REDIS_URL","value":"redis://redis-main:6379"}]}]}}},"status":{"readyReplicas":2}}]}`))
		case "/apis/apps/v1/namespaces/prod/statefulsets":
			_, _ = w.Write([]byte(`{"kind":"StatefulSetList","items":[{"metadata":{"name":"redis-main","namespace":"prod"},"spec":{"template":{"spec":{"containers":[{"name":"redis","image":"redis:7"}]}}}}]}`))
		case "/api/v1/namespaces/prod/services":
			_, _ = w.Write([]byte(`{"kind":"ServiceList","items":[]}`))
		case "/apis/networking.k8s.io/v1/namespaces/prod/ingresses":
			_, _ = w.Write([]byte(`{"kind":"IngressList","items":[]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ts.Close()

	scraper := &KubernetesScraper{
		TargetName: "prod-cluster",
		APIServer:  ts.URL,
		Token:      "test-sa-token",
		Namespaces: []string{"prod"},
		HTTPClient: ts.Client(),
	}
	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Scrape failed: %v", err)
	}
	if len(batch.Services) != 1 || batch.Services[0].Name != "billing" || batch.Services[0].Source != domain.SourceK8s {
		t.Fatalf("unexpected services: %+v", batch.Services)
	}
	if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerRedis {
		t.Fatalf("unexpected containers: %+v", batch.Containers)
	}
	if len(batch.Edges) != 1 || batch.Edges[0].Kind != domain.EdgeCache {
		t.Fatalf("unexpected edges: %+v", batch.Edges)
	}
}

func TestKubernetesCatalogURLSanitization(t *testing.T) {
	manifest := `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: catalog-svc
  namespace: prod
  annotations:
    aine.dev/repo: "https://github.com/acme/catalog-svc"
    aine.dev/runbook: "javascript:alert(1)"
    aine.dev/dashboard: "//evil.example/dash"
    aine.dev/description: "Catalog service"
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/catalog-svc:1.0
`
	batch, err := ParseKubernetesYAML([]byte(manifest))
	if err != nil {
		t.Fatalf("ParseKubernetesYAML failed: %v", err)
	}
	if len(batch.Services) != 1 || batch.Services[0].Catalog == nil {
		t.Fatalf("expected service with catalog, got %+v", batch.Services)
	}
	cat := batch.Services[0].Catalog
	if cat.RepoURL != "https://github.com/acme/catalog-svc" {
		t.Fatalf("expected safe repo URL preserved, got %q", cat.RepoURL)
	}
	if cat.RunbookURL != "" {
		t.Fatalf("expected javascript: runbook URL stripped, got %q", cat.RunbookURL)
	}
	if cat.DashboardURL != "" {
		t.Fatalf("expected protocol-relative dashboard URL stripped, got %q", cat.DashboardURL)
	}
	if sanitizeExternalURL("  http://internal.example/runbook  ") != "http://internal.example/runbook" {
		t.Fatal("expected trimmed http URL to be allowed")
	}
	if sanitizeExternalURL("https://example.com/\nfoo") != "" {
		t.Fatal("expected control character URL to be rejected")
	}
	if sanitizeExternalURL("http://:8080/path") != "" {
		t.Fatal("expected empty-hostname URL with port to be rejected")
	}
}

func TestKubernetesOwnerPrecedence(t *testing.T) {
	manifest := `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ann-wins
  namespace: ns-fallback
  annotations:
    aine.dev/owner: "ann-owner"
  labels:
    aine.dev/owner: "lbl-aine-owner"
    owner: "lbl-owner"
    team: "lbl-team"
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/ann-wins:1.0
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: lbl-wins
  namespace: ns-fallback
  labels:
    aine.dev/owner: "lbl-aine-owner"
    owner: "lbl-owner"
    team: "lbl-team"
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/lbl-wins:1.0
`
	batch, err := ParseKubernetesYAML([]byte(manifest))
	if err != nil {
		t.Fatalf("ParseKubernetesYAML failed: %v", err)
	}
	got := make(map[string]string, len(batch.Services))
	for _, s := range batch.Services {
		got[s.Name] = s.Owner
	}
	if got["ann-wins"] != "ann-owner" {
		t.Fatalf("ann-wins owner = %q, want ann-owner", got["ann-wins"])
	}
	if got["lbl-wins"] != "lbl-aine-owner" {
		t.Fatalf("lbl-wins owner = %q, want lbl-aine-owner", got["lbl-wins"])
	}
}

func TestParseKubernetesYAML_Lists(t *testing.T) {
	t.Run("unwraps generic kind List and multi-doc YAML", func(t *testing.T) {
		manifest := `
apiVersion: v1
kind: List
items:
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: payments-api
      namespace: billing
    spec:
      template:
        spec:
          containers:
            - name: app
              image: acme/payments-api:1.0
              env:
                - name: REDIS_URL
                  value: redis://payments-redis:6379
  - apiVersion: apps/v1
    kind: StatefulSet
    metadata:
      name: payments-redis
      namespace: billing
    spec:
      template:
        spec:
          containers:
            - name: redis
              image: redis:7
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: billing-ing
  namespace: billing
spec:
  rules:
    - host: pay.acme.io
      http:
        paths:
          - path: /
            backend:
              service:
                name: payments-api
`
		batch, err := ParseKubernetesYAML([]byte(manifest))
		if err != nil {
			t.Fatalf("ParseKubernetesYAML failed: %v", err)
		}
		if len(batch.Services) != 2 {
			t.Fatalf("expected payments-api and ingress services, got %+v", batch.Services)
		}
		if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerRedis {
			t.Fatalf("expected 1 redis container, got %+v", batch.Containers)
		}
		if len(batch.Edges) != 2 {
			t.Fatalf("expected 2 edges (ingress->payments-api, payments-api->redis), got %+v", batch.Edges)
		}
	})

	t.Run("unwraps DeploymentList and defaults missing item Kind", func(t *testing.T) {
		manifest := `
apiVersion: apps/v1
kind: DeploymentList
items:
  - metadata:
      name: catalog-api
      namespace: shop
    spec:
      template:
        spec:
          containers:
            - name: app
              image: acme/catalog-api:2.0
  - kind: Service
    metadata:
      name: catalog-worker
      namespace: shop
`
		batch, err := ParseKubernetesYAML([]byte(manifest))
		if err != nil {
			t.Fatalf("ParseKubernetesYAML failed: %v", err)
		}
		got := make(map[string]domain.Service, len(batch.Services))
		for _, s := range batch.Services {
			got[s.Name] = s
		}
		if _, ok := got["catalog-api"]; !ok {
			t.Fatalf("expected catalog-api with defaulted Deployment kind, got %+v", batch.Services)
		}
		if _, ok := got["catalog-worker"]; !ok {
			t.Fatalf("expected catalog-worker preserving explicit Service kind, got %+v", batch.Services)
		}
	})

	t.Run("empty List returns error", func(t *testing.T) {
		_, err := ParseKubernetesYAML([]byte("apiVersion: v1\nkind: List\nitems: []\n"))
		if err == nil {
			t.Fatal("expected error for empty List manifest")
		}
	})
}

func TestParseKubernetesYAML_ConfigMapSecretAndHostMatching(t *testing.T) {
	pgDSN := "postgres://svcuser:TOP_SECRET_PW_99@orders-pg.prod.svc.cluster.local:5432/orders"
	pgDSNB64 := base64.StdEncoding.EncodeToString([]byte(pgDSN))

	manifest := `
apiVersion: v1
kind: ConfigMap
metadata:
  name: orders-cfg
  namespace: prod
data:
  PAYMENTS_URL: "http://payments.prod.svc.cluster.local:8080/v1"
  REDIS_HOST: "redis-main.infra.svc:6379"
  EXTERNAL_PAY_URL: "https://pay.example.com"
  PAYMENTS_MODE: "true"
---
apiVersion: v1
kind: Secret
metadata:
  name: orders-secret
  namespace: prod
data:
  DATABASE_URL: "` + pgDSNB64 + `"
stringData:
  KAFKA_ADDR: "kafka-broker:9092"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
  namespace: prod
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/orders-api:1.0
          envFrom:
            - configMapRef:
                name: orders-cfg
          env:
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: orders-secret
                  key: DATABASE_URL
            - name: KAFKA_BROKERS
              valueFrom:
                secretKeyRef:
                  name: orders-secret
                  key: KAFKA_ADDR
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payments
  namespace: prod
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/payments:1.0
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: pay
  namespace: prod
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/pay:1.0
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: orders-pg
  namespace: prod
spec:
  template:
    spec:
      containers:
        - name: postgres
          image: postgres:16
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: redis-main
  namespace: infra
spec:
  template:
    spec:
      containers:
        - name: redis
          image: redis:7
---
apiVersion: v1
kind: Service
metadata:
  name: kafka-broker
  namespace: prod
`
	batch, err := ParseKubernetesYAML([]byte(manifest))
	if err != nil {
		t.Fatalf("ParseKubernetesYAML failed: %v", err)
	}

	edgeTargets := make(map[string]bool)
	for _, e := range batch.Edges {
		if e.From == "svc:orders-api" {
			edgeTargets[e.To] = true
		}
		for _, op := range e.Operations {
			if strings.Contains(op, "TOP_SECRET_PW_99") || strings.Contains(op, "postgres://") {
				t.Fatalf("secret value leaked into edge operations: %+v", e)
			}
		}
		if strings.Contains(e.Protocol, "TOP_SECRET_PW_99") {
			t.Fatalf("secret value leaked into edge protocol: %+v", e)
		}
	}

	for _, want := range []string{"svc:payments", "container:postgres", "container:redis", "container:kafka"} {
		if !edgeTargets[want] {
			t.Fatalf("expected edge orders-api -> %s, got edges=%+v", want, batch.Edges)
		}
	}
	if edgeTargets["svc:pay"] {
		t.Fatalf("unexpected false-positive edge orders-api -> svc:pay from PAYMENTS_MODE or pay.example.com: %+v", batch.Edges)
	}
}
