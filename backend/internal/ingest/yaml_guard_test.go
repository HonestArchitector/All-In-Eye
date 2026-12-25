package ingest

import (
	"bytes"
	"strings"
	"testing"
)

func TestValidateYAMLPayloadBillionLaughs(t *testing.T) {
	bomb := []byte(`
a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]
b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]
c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]
d: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]
services:
  api:
    image: alpine
    environment: *d
`)
	if _, err := ParseCompose(bomb); err == nil {
		t.Fatal("expected ParseCompose to reject billion-laughs YAML bomb")
	}
	if _, err := ParseKubernetesYAML(bomb); err == nil {
		t.Fatal("expected ParseKubernetesYAML to reject billion-laughs YAML bomb")
	}
}

func TestValidateYAMLPayloadDeepNesting(t *testing.T) {
	var b strings.Builder
	b.WriteString("services:\n  api:\n    image: alpine\n    labels:\n")
	for i := 0; i < 40; i++ {
		b.WriteString(strings.Repeat("  ", i+3))
		b.WriteString("k:\n")
	}
	if _, err := ParseCompose([]byte(b.String())); err == nil || !strings.Contains(err.Error(), "depth") {
		t.Fatalf("expected nesting depth error, got %v", err)
	}
}

func TestValidateYAMLPayloadOversize(t *testing.T) {
	big := bytes.Repeat([]byte("a"), maxIngestYAMLBytes+1)
	if err := validateYAMLPayload(big, false); err == nil || !strings.Contains(err.Error(), "maximum size") {
		t.Fatalf("expected maximum size error, got %v", err)
	}
}

func TestValidateYAMLPayloadTooManyDocuments(t *testing.T) {
	var b strings.Builder
	for i := 0; i < maxYAMLDocuments+1; i++ {
		if i > 0 {
			b.WriteString("---\n")
		}
		b.WriteString("kind: Service\nmetadata:\n  name: svc\n")
	}
	if err := validateYAMLPayload([]byte(b.String()), true); err == nil || !strings.Contains(err.Error(), "document count") {
		t.Fatalf("expected document count error, got %v", err)
	}
}

func TestValidateYAMLPayloadTooManyAliases(t *testing.T) {
	var b strings.Builder
	b.WriteString("base: &base\n  a: 1\nitems:\n")
	for i := 0; i < maxYAMLAliases+1; i++ {
		b.WriteString("  - *base\n")
	}
	if err := validateYAMLPayload([]byte(b.String()), false); err == nil || !strings.Contains(err.Error(), "alias count") {
		t.Fatalf("expected alias count error, got %v", err)
	}
}

func TestValidateYAMLPayloadAllowsValidComposeAnchorAndMultiDocK8s(t *testing.T) {
	compose := []byte(`
x-common-env: &common_env
  LOG_LEVEL: info
  ENV: prod
services:
  postgres:
    image: postgres:16-alpine
  api:
    image: acme/api:1.0
    environment: *common_env
    depends_on:
      - postgres
  worker:
    image: acme/worker:1.0
    environment: *common_env
    depends_on:
      - postgres
`)
	batch, err := ParseCompose(compose)
	if err != nil {
		t.Fatalf("expected valid compose with flat anchor to succeed, got %v", err)
	}
	if len(batch.Services) != 2 || len(batch.Containers) != 1 {
		t.Fatalf("unexpected compose batch: %+v", batch)
	}

	k8s := []byte(`
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  template:
    spec:
      containers:
        - name: web
          image: nginx:1.27
---
apiVersion: v1
kind: Service
metadata:
  name: web
`)
	if _, err := ParseKubernetesYAML(k8s); err != nil {
		t.Fatalf("expected valid multi-doc k8s yaml to succeed, got %v", err)
	}
}

func TestValidateYAMLPayloadCumulativeMultiDocLimits(t *testing.T) {
	// 2 docs each with 20 aliases (40 total > maxYAMLAliases=32)
	var aliasDoc strings.Builder
	for d := 0; d < 2; d++ {
		if d > 0 {
			aliasDoc.WriteString("---\n")
		}
		aliasDoc.WriteString("base: &base\n  a: 1\nitems:\n")
		for i := 0; i < 20; i++ {
			aliasDoc.WriteString("  - *base\n")
		}
	}
	if err := validateYAMLPayload([]byte(aliasDoc.String()), true); err == nil || !strings.Contains(err.Error(), "alias count") {
		t.Fatalf("expected cumulative alias count error across docs, got %v", err)
	}

	// 15 docs each with ~2,000 scalar items (~30,000 total > maxYAMLNodes=25,000)
	var nodesDoc strings.Builder
	for d := 0; d < 15; d++ {
		if d > 0 {
			nodesDoc.WriteString("---\n")
		}
		nodesDoc.WriteString("items:\n")
		for i := 0; i < 2000; i++ {
			nodesDoc.WriteString("  - x\n")
		}
	}
	if err := validateYAMLPayload([]byte(nodesDoc.String()), true); err == nil || !strings.Contains(err.Error(), "node count") {
		t.Fatalf("expected cumulative node count error across docs, got %v", err)
	}
}

func TestValidateYAMLPayloadLinearAnchorAmplification(t *testing.T) {
	// Flat 2,000-entry anchor referenced 30 times: raw nodes ~2,040 (<25,000), aliases 30 (<=32),
	// expanded nodes = 30 * 2,001 > 50,000 -> rejected.
	var b strings.Builder
	b.WriteString("x-big: &big\n")
	for i := 0; i < 2000; i++ {
		b.WriteString("  - v\n")
	}
	b.WriteString("refs:\n")
	for i := 0; i < 30; i++ {
		b.WriteString("  - *big\n")
	}
	if err := validateYAMLPayload([]byte(b.String()), false); err == nil || !strings.Contains(err.Error(), "expanded node count") {
		t.Fatalf("expected expanded node count error for linear anchor amplification, got %v", err)
	}
}
