package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func newTestServer(t *testing.T) (*Server, func()) {
	t.Helper()
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open in-memory sqlite: %v", err)
	}
	return NewServer(repo), func() { _ = repo.Close() }
}

func TestDemoSeedAndTopologyFlow(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// Seed demo
	req := httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/demo/seed status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var topo domain.Topology
	if err := json.Unmarshal(rec.Body.Bytes(), &topo); err != nil {
		t.Fatalf("decode topology: %v", err)
	}
	if topo.SchemaVersion != domain.SchemaVersion {
		t.Fatalf("schemaVersion = %q, want %q", topo.SchemaVersion, domain.SchemaVersion)
	}
	if len(topo.Services) != 2 || len(topo.Containers) != 3 || len(topo.Edges) != 5 {
		t.Fatalf("unexpected demo counts: services=%d containers=%d edges=%d",
			len(topo.Services), len(topo.Containers), len(topo.Edges))
	}

	// Fetch snapshot for Service A
	snapReq := httptest.NewRequest(http.MethodGet, "/api/services/svc:service-a/snapshot", nil)
	snapRec := httptest.NewRecorder()
	srv.ServeHTTP(snapRec, snapReq)
	if snapRec.Code != http.StatusOK {
		t.Fatalf("GET snapshot status = %d, body = %s", snapRec.Code, snapRec.Body.String())
	}
}

func TestDraftAndLayoutPersistence(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// Save layout
	layoutBody := []byte(`{"svc:service-a":{"x":120,"y":240}}`)
	req := httptest.NewRequest(http.MethodPut, "/api/layout", bytes.NewReader(layoutBody))
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/layout status = %d", rec.Code)
	}

	getRec := httptest.NewRecorder()
	srv.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/api/layout", nil))
	var positions map[string]domain.NodePosition
	if err := json.Unmarshal(getRec.Body.Bytes(), &positions); err != nil {
		t.Fatalf("decode layout: %v", err)
	}
	if positions["svc:service-a"].X != 120 || positions["svc:service-a"].Y != 240 {
		t.Fatalf("unexpected layout position: %+v", positions["svc:service-a"])
	}

	// Save draft
	draftBody := []byte(`{"name":"Decouple Redis","removedEdges":["e1"],"addedNodes":[],"addedEdges":[],"notes":[{"id":"n1","text":"Move to Kafka","x":50,"y":60}]}`)
	dRec := httptest.NewRecorder()
	srv.ServeHTTP(dRec, httptest.NewRequest(http.MethodPut, "/api/drafts/plan-1", bytes.NewReader(draftBody)))
	if dRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/drafts/plan-1 status = %d, body = %s", dRec.Code, dRec.Body.String())
	}

	listRec := httptest.NewRecorder()
	srv.ServeHTTP(listRec, httptest.NewRequest(http.MethodGet, "/api/drafts", nil))
	var drafts []domain.DraftOverlay
	if err := json.Unmarshal(listRec.Body.Bytes(), &drafts); err != nil {
		t.Fatalf("decode drafts: %v", err)
	}
	if len(drafts) != 1 || drafts[0].ID != "plan-1" || len(drafts[0].Notes) != 1 {
		t.Fatalf("unexpected drafts list: %+v", drafts)
	}
}

func TestHeuristicsAndBindingsEndpoints(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	seedRec := httptest.NewRecorder()
	srv.ServeHTTP(seedRec, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
	if seedRec.Code != http.StatusOK {
		t.Fatalf("seed failed: %d", seedRec.Code)
	}

	hRec := httptest.NewRecorder()
	srv.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/api/heuristics", nil))
	if hRec.Code != http.StatusOK {
		t.Fatalf("GET /api/heuristics status = %d", hRec.Code)
	}
	var findings []domain.HeuristicFinding
	if err := json.Unmarshal(hRec.Body.Bytes(), &findings); err != nil {
		t.Fatalf("decode heuristics: %v", err)
	}
	if len(findings) == 0 {
		t.Fatalf("expected at least 1 heuristic finding for demo topology (blast radius on Order 1)")
	}

	bRec := httptest.NewRecorder()
	srv.ServeHTTP(bRec, httptest.NewRequest(http.MethodGet, "/api/bindings", nil))
	if bRec.Code != http.StatusOK {
		t.Fatalf("GET /api/bindings status = %d", bRec.Code)
	}
	var bindings []domain.ResourceBinding
	if err := json.Unmarshal(bRec.Body.Bytes(), &bindings); err != nil {
		t.Fatalf("decode bindings: %v", err)
	}
	if len(bindings) < 4 {
		t.Fatalf("expected >= 4 explicit code bindings in demo, got %d: %+v", len(bindings), bindings)
	}
}

func TestSnapshotsAndDiffEndpoints(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// Seed demo topology and save release v1.0.0 snapshot.
	seedRec := httptest.NewRecorder()
	srv.ServeHTTP(seedRec, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
	if seedRec.Code != http.StatusOK {
		t.Fatalf("seed failed: %d", seedRec.Code)
	}

	snapReq := httptest.NewRequest(http.MethodPost, "/api/snapshots", strings.NewReader(`{"id":"rel-1","label":"v1.0.0"}`))
	snapRec := httptest.NewRecorder()
	srv.ServeHTTP(snapRec, snapReq)
	if snapRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/snapshots status = %d, body=%s", snapRec.Code, snapRec.Body.String())
	}

	// Add a new service and edge via OTLP trace so Live diverges from v1.0.0.
	otlpBody := `{
		"resourceSpans": [{
			"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "Billing Service"}}]},
			"scopeSpans": [{
				"spans": [{
					"name": "publish payments",
					"kind": 4,
					"attributes": [
						{"key": "messaging.system", "value": {"stringValue": "kafka"}},
						{"key": "messaging.destination.name", "value": {"stringValue": "payments"}}
					]
				}]
			}]
		}]
	}`
	otlpRec := httptest.NewRecorder()
	srv.ServeHTTP(otlpRec, httptest.NewRequest(http.MethodPost, "/v1/traces", strings.NewReader(otlpBody)))
	if otlpRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/traces status = %d", otlpRec.Code)
	}

	// List snapshots
	listRec := httptest.NewRecorder()
	srv.ServeHTTP(listRec, httptest.NewRequest(http.MethodGet, "/api/snapshots", nil))
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/snapshots status = %d", listRec.Code)
	}
	var listResp struct {
		Snapshots []domain.TopologySnapshotMeta `json:"snapshots"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode snapshots: %v", err)
	}
	if len(listResp.Snapshots) != 1 || listResp.Snapshots[0].ID != "rel-1" {
		t.Fatalf("unexpected snapshots list: %+v", listResp.Snapshots)
	}

	// Compare rel-1 -> live
	diffRec := httptest.NewRecorder()
	srv.ServeHTTP(diffRec, httptest.NewRequest(http.MethodGet, "/api/diff?from=rel-1&to=live", nil))
	if diffRec.Code != http.StatusOK {
		t.Fatalf("GET /api/diff status = %d, body=%s", diffRec.Code, diffRec.Body.String())
	}
	var diff domain.TopologyDiff
	if err := json.Unmarshal(diffRec.Body.Bytes(), &diff); err != nil {
		t.Fatalf("decode diff: %v", err)
	}
	if diff.Summary.AddedServices != 1 || diff.Summary.AddedResources < 1 || diff.Summary.AddedEdges < 1 {
		t.Fatalf("expected added service/resource/edge in diff, got %+v", diff.Summary)
	}

	// Delete snapshot
	delRec := httptest.NewRecorder()
	srv.ServeHTTP(delRec, httptest.NewRequest(http.MethodDelete, "/api/snapshots/rel-1", nil))
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/snapshots/rel-1 status = %d", delRec.Code)
	}
}

func TestSnapshotEnvelopeAndResourceNameBinding(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// Seed demo so resource "Order 1" exists in topology.
	seedRec := httptest.NewRecorder()
	srv.ServeHTTP(seedRec, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
	if seedRec.Code != http.StatusOK {
		t.Fatalf("seed failed: %d", seedRec.Code)
	}

	// Upload snapshot using IRIS_SDK_CONTRACT envelope { version, language, facts } + resourceName.
	body := `{
		"version": "v1.4.2",
		"language": "go",
		"facts": {
			"schemaVersion": "1.0.0",
			"language": "go",
			"modules": [
				{"id": "internal/kafka", "layer": "infrastructure", "files": 2, "loc": 190}
			],
			"edges": [],
			"resourceBindings": [
				{
					"resourceName": "Order 1",
					"moduleId": "internal/kafka",
					"filePath": "internal/kafka/producer.go:42",
					"symbol": "PublishOrderCreated",
					"operation": "publish"
				}
			]
		}
	}`
	putRec := httptest.NewRecorder()
	srv.ServeHTTP(putRec, httptest.NewRequest(http.MethodPost, "/api/services/svc:service-a/snapshot", strings.NewReader(body)))
	if putRec.Code != http.StatusOK {
		t.Fatalf("POST snapshot status = %d, body = %s", putRec.Code, putRec.Body.String())
	}

	// GET snapshot must return unwrapped facts at top-level `facts.modules`.
	getRec := httptest.NewRecorder()
	srv.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/api/services/svc:service-a/snapshot", nil))
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET snapshot status = %d, body = %s", getRec.Code, getRec.Body.String())
	}
	var snapResp struct {
		Version  string `json:"version"`
		Language string `json:"language"`
		Facts    struct {
			SchemaVersion string `json:"schemaVersion"`
			Modules       []struct {
				ID string `json:"id"`
			} `json:"modules"`
		} `json:"facts"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &snapResp); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if snapResp.Version != "v1.4.2" || snapResp.Language != "go" || snapResp.Facts.SchemaVersion != "1.0.0" || len(snapResp.Facts.Modules) != 1 {
		t.Fatalf("unexpected unwrapped snapshot: %+v", snapResp)
	}

	// GET /api/bindings must resolve explicit resourceName binding.
	bindRec := httptest.NewRecorder()
	srv.ServeHTTP(bindRec, httptest.NewRequest(http.MethodGet, "/api/bindings", nil))
	if bindRec.Code != http.StatusOK {
		t.Fatalf("GET /api/bindings status = %d", bindRec.Code)
	}
	var bindings []domain.ResourceBinding
	if err := json.Unmarshal(bindRec.Body.Bytes(), &bindings); err != nil {
		t.Fatalf("decode bindings: %v", err)
	}
	found := false
	for _, b := range bindings {
		if b.ServiceID == "svc:service-a" && b.ResourceName == "Order 1" && b.ModuleID == "internal/kafka" && b.Symbol == "PublishOrderCreated" && b.Source == "explicit" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected explicit resourceName binding for Order 1 -> internal/kafka, got %+v", bindings)
	}
}
