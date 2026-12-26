package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
)

func TestExportStaticPlayground(t *testing.T) {
	outDir := t.TempDir()
	if err := ExportStaticPlayground(context.Background(), outDir); err != nil {
		t.Fatalf("ExportStaticPlayground failed: %v", err)
	}

	// Verify index.json.
	indexBytes, err := os.ReadFile(filepath.Join(outDir, "index.json"))
	if err != nil {
		t.Fatalf("read index.json: %v", err)
	}
	var index struct {
		AuthStatus map[string]any     `json:"authStatus"`
		AuthMe     map[string]any     `json:"authMe"`
		Workspaces []domain.Workspace `json:"workspaces"`
		DefaultWS  string             `json:"defaultWorkspace"`
	}
	if err := json.Unmarshal(indexBytes, &index); err != nil {
		t.Fatalf("unmarshal index.json: %v", err)
	}
	if index.DefaultWS != "ecommerce-outbox" {
		t.Fatalf("expected defaultWorkspace ecommerce-outbox, got %q", index.DefaultWS)
	}
	if index.AuthMe["playground"] != true {
		t.Fatalf("expected authMe.playground=true, got %v", index.AuthMe["playground"])
	}
	if email, _ := index.AuthMe["email"].(string); strings.TrimSpace(email) != "" {
		t.Fatalf("expected empty authMe.email in static playground export, got %q", email)
	}
	wsSet := make(map[string]bool, len(index.Workspaces))
	for _, ws := range index.Workspaces {
		wsSet[ws.ID] = true
	}
	for _, id := range ingest.PlaygroundWorkspaces {
		if !wsSet[id] {
			t.Fatalf("missing workspace %q in index.json", id)
		}
	}

	forbiddenMarkers := []string{"nat_", "PRIVATE KEY", "webhookUrl", "chatId"}
	checkNoSecrets := func(path string, data []byte) {
		t.Helper()
		s := string(data)
		for _, marker := range forbiddenMarkers {
			if strings.Contains(s, marker) {
				t.Errorf("%s contains forbidden marker %q", path, marker)
			}
		}
	}
	checkNoSecrets("index.json", indexBytes)

	// Verify all 4 workspace JSON files and all 8 embed SVGs.
	for _, wsID := range ingest.PlaygroundWorkspaces {
		wsPath := filepath.Join(outDir, "workspaces", wsID+".json")
		wsBytes, err := os.ReadFile(wsPath)
		if err != nil {
			t.Fatalf("read %s: %v", wsPath, err)
		}
		checkNoSecrets(wsPath, wsBytes)

		var bundle struct {
			Topology         domain.Topology              `json:"topology"`
			Layout           map[string]any               `json:"layout"`
			Heuristics       []json.RawMessage            `json:"heuristics"`
			Bindings         []json.RawMessage            `json:"bindings"`
			Drafts           []json.RawMessage            `json:"drafts"`
			DraftVersions    map[string][]json.RawMessage `json:"draftVersions"`
			Flows            []json.RawMessage            `json:"flows"`
			Snapshots        []json.RawMessage            `json:"snapshots"`
			Diffs            map[string]json.RawMessage   `json:"diffs"`
			ChangeFeed       struct {
				Entries []domain.ChangeFeedEntry `json:"entries"`
			} `json:"changeFeed"`
			DigestPreviews   map[string]json.RawMessage `json:"digestPreviews"`
			ServiceSnapshots map[string]json.RawMessage `json:"serviceSnapshots"`
			Telemetry        struct {
				Summary          domain.TelemetrySummary    `json:"summary"`
				Traces           []domain.TraceSummary      `json:"traces"`
				TraceDetails     map[string]json.RawMessage `json:"traceDetails"`
				Logs             []domain.LogRecord         `json:"logs"`
				Errors           []json.RawMessage          `json:"errors"`
				MetricsAll       json.RawMessage            `json:"metricsAll"`
				MetricsByService map[string]json.RawMessage `json:"metricsByService"`
			} `json:"telemetry"`
		}
		if err := json.Unmarshal(wsBytes, &bundle); err != nil {
			t.Fatalf("unmarshal %s: %v", wsPath, err)
		}
		if bundle.Heuristics == nil || bundle.Bindings == nil || bundle.Drafts == nil ||
			bundle.Flows == nil || bundle.Snapshots == nil ||
			bundle.Telemetry.Traces == nil || bundle.Telemetry.Logs == nil || bundle.Telemetry.Errors == nil {
			t.Errorf("workspace %s has nil array field(s) instead of []", wsID)
		}
		if _, ok := bundle.DigestPreviews[""]; !ok {
			t.Errorf("workspace %s missing default digestPreviews[\"\"] entry", wsID)
		}

		if wsID == "ecommerce-outbox" {
			if len(bundle.Topology.Services) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty topology.services")
			}
			if len(bundle.Telemetry.Traces) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty telemetry.traces")
			}
			if len(bundle.Telemetry.TraceDetails) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty telemetry.traceDetails")
			}
			if len(bundle.Telemetry.Logs) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty telemetry.logs")
			}
			if len(bundle.Diffs) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty diffs")
			}
			if len(bundle.DigestPreviews) < 2 {
				t.Errorf("ecommerce-outbox: expected default and snapshot digestPreviews, got %d", len(bundle.DigestPreviews))
			}
			if len(bundle.ServiceSnapshots) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty serviceSnapshots")
			}
			if len(bundle.ChangeFeed.Entries) == 0 {
				t.Errorf("ecommerce-outbox: expected non-empty changeFeed.entries")
			}
		}

		for _, theme := range []string{"dark", "light"} {
			svgPath := filepath.Join(outDir, "embed", wsID+"-"+theme+".svg")
			svgBytes, err := os.ReadFile(svgPath)
			if err != nil {
				t.Fatalf("read %s: %v", svgPath, err)
			}
			if !strings.Contains(string(svgBytes), "<svg") {
				t.Errorf("%s does not contain <svg", svgPath)
			}
			checkNoSecrets(svgPath, svgBytes)
		}
	}
}
