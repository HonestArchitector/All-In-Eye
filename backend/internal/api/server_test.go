package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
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

func TestOwnershipEndpoints(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// Seed demo topology (svc:service-a, svc:service-b)
	seedRec := httptest.NewRecorder()
	srv.ServeHTTP(seedRec, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
	if seedRec.Code != http.StatusOK {
		t.Fatalf("seed failed: %d", seedRec.Code)
	}

	// PATCH owner happy path (control chars stripped/normalized)
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte("{\"owner\":\"  core\\r\\nplatform\\t\\u0000team  \"}")))
	patchRec := httptest.NewRecorder()
	srv.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH owner status = %d, body = %s", patchRec.Code, patchRec.Body.String())
	}
	var updated domain.Service
	if err := json.Unmarshal(patchRec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated service: %v", err)
	}
	if updated.Owner != "core  platform team" || !updated.OwnerLocked {
		t.Fatalf("unexpected updated service: %+v", updated)
	}

	// Invalid JSON -> 400
	badJSONRec := httptest.NewRecorder()
	srv.ServeHTTP(badJSONRec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", strings.NewReader("{bad")))
	if badJSONRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid JSON, got %d", badJSONRec.Code)
	}

	// PATCH unknown service -> 404
	missRec := httptest.NewRecorder()
	srv.ServeHTTP(missRec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:nope/owner", bytes.NewReader([]byte(`{"owner":"team"}`))))
	if missRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown service, got %d", missRec.Code)
	}

	// PATCH 128 multi-byte runes -> 200; 129 multi-byte runes -> 400
	exact128 := `{"owner":"` + strings.Repeat("é", 128) + `"}`
	ok128Rec := httptest.NewRecorder()
	srv.ServeHTTP(ok128Rec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(exact128))))
	if ok128Rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for 128 multi-byte runes, got %d (%s)", ok128Rec.Code, ok128Rec.Body.String())
	}
	tooLong129 := `{"owner":"` + strings.Repeat("é", 129) + `"}`
	longRec := httptest.NewRecorder()
	srv.ServeHTTP(longRec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(tooLong129))))
	if longRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for 129 multi-byte runes, got %d", longRec.Code)
	}

	// Restore clean ASCII locked owner before CODEOWNERS test
	restoreRec := httptest.NewRecorder()
	srv.ServeHTTP(restoreRec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(`{"owner":"core-platform team"}`))))
	if restoreRec.Code != http.StatusOK {
		t.Fatalf("restore owner failed: %d", restoreRec.Code)
	}

	// POST /api/ingest/codeowners must update unlocked service-b and skip locked service-a
	coBody := "/services/service-a/ @override-attempt\n/services/service-b/ @fulfillment-team\n"
	coRec := httptest.NewRecorder()
	srv.ServeHTTP(coRec, httptest.NewRequest(http.MethodPost, "/api/ingest/codeowners", strings.NewReader(coBody)))
	if coRec.Code != http.StatusOK {
		t.Fatalf("POST codeowners status = %d, body = %s", coRec.Code, coRec.Body.String())
	}
	var coResp struct {
		Matched       int             `json:"matched"`
		Updated       int             `json:"updated"`
		SkippedLocked int             `json:"skippedLocked"`
		Topology      domain.Topology `json:"topology"`
	}
	if err := json.Unmarshal(coRec.Body.Bytes(), &coResp); err != nil {
		t.Fatalf("decode codeowners resp: %v", err)
	}
	if coResp.Matched != 2 || coResp.Updated != 1 || coResp.SkippedLocked != 1 {
		t.Fatalf("expected matched=2 updated=1 skippedLocked=1, got %+v", coResp)
	}
	for _, s := range coResp.Topology.Services {
		if s.ID == "svc:service-a" && s.Owner != "core-platform team" {
			t.Fatalf("locked service-a owner was overwritten: %+v", s)
		}
		if s.ID == "svc:service-b" && s.Owner != "@fulfillment-team" {
			t.Fatalf("service-b owner not updated from CODEOWNERS: %+v", s)
		}
	}

	// Whitespace-only owner clears and unlocks
	unlockRec := httptest.NewRecorder()
	srv.ServeHTTP(unlockRec, httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(`{"owner":"   \t  "}`))))
	if unlockRec.Code != http.StatusOK {
		t.Fatalf("unlock owner status = %d", unlockRec.Code)
	}
	var unlocked domain.Service
	if err := json.Unmarshal(unlockRec.Body.Bytes(), &unlocked); err != nil {
		t.Fatalf("decode unlocked service: %v", err)
	}
	if unlocked.Owner != "" || unlocked.OwnerLocked {
		t.Fatalf("expected cleared unlocked owner, got %+v", unlocked)
	}

	// POST /api/ingest/catalog happy path
	catYAML := `
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: search-api
spec:
  owner: group:default/search-squad
  system: discovery
`
	catRec := httptest.NewRecorder()
	srv.ServeHTTP(catRec, httptest.NewRequest(http.MethodPost, "/api/ingest/catalog", strings.NewReader(catYAML)))
	if catRec.Code != http.StatusOK {
		t.Fatalf("POST catalog status = %d, body = %s", catRec.Code, catRec.Body.String())
	}
	var catResp struct {
		Imported int             `json:"imported"`
		Topology domain.Topology `json:"topology"`
	}
	if err := json.Unmarshal(catRec.Body.Bytes(), &catResp); err != nil {
		t.Fatalf("decode catalog resp: %v", err)
	}
	if catResp.Imported != 1 {
		t.Fatalf("expected 1 imported component, got %d", catResp.Imported)
	}

	// POST /api/ingest/catalog YAML bomb -> 400
	bomb := "a: &a [\"x\",\"x\"]\nb: &b [*a, *a]\nkind: Component\nmetadata:\n  name: bad\n"
	bombRec := httptest.NewRecorder()
	srv.ServeHTTP(bombRec, httptest.NewRequest(http.MethodPost, "/api/ingest/catalog", strings.NewReader(bomb)))
	if bombRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for YAML bomb catalog, got %d", bombRec.Code)
	}

	// Viewer role -> 403 and Editor role -> 200 when auth enabled
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer-tok", TokenHash: auth.HashToken("viewer-secret"), Role: "viewer"},
			{Name: "editor-tok", TokenHash: auth.HashToken("editor-secret"), Role: "editor"},
		},
	}))
	viewerReq := httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(`{"owner":"denied"}`)))
	viewerReq.Header.Set("Authorization", "Bearer viewer-secret")
	viewerRec := httptest.NewRecorder()
	srv.ServeHTTP(viewerRec, viewerReq)
	if viewerRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer PATCH owner, got %d", viewerRec.Code)
	}

	editorReq := httptest.NewRequest(http.MethodPatch, "/api/services/svc:service-a/owner", bytes.NewReader([]byte(`{"owner":"editor-team"}`)))
	editorReq.Header.Set("Authorization", "Bearer editor-secret")
	editorRec := httptest.NewRecorder()
	srv.ServeHTTP(editorRec, editorReq)
	if editorRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for editor PATCH owner, got %d (%s)", editorRec.Code, editorRec.Body.String())
	}
}

func TestSaveDraftValidation(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	badColor := []byte(`{"name":"Evil","teams":[{"id":"t1","name":"Team","kind":"stream-aligned","colorToken":"url(https://evil.example/beacon)","serviceIds":[]}]}`)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-color", bytes.NewReader(badColor)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsafe colorToken, got %d (%s)", rec.Code, rec.Body.String())
	}

	badKind := []byte(`{"name":"BadKind","teams":[{"id":"t1","name":"Team","kind":"squad","serviceIds":[]}]}`)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-kind", bytes.NewReader(badKind)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid team kind, got %d (%s)", rec.Code, rec.Body.String())
	}

	badSim := []byte(`{"name":"BadSim","addedNodes":[{"id":"n1","name":"API","kind":"service","x":0,"y":0,"simProfile":{"capacityRps":99999999}}]}`)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-sim", bytes.NewReader(badSim)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for out-of-range simProfile, got %d (%s)", rec.Code, rec.Body.String())
	}

	valid := []byte(`{"name":"Valid","mode":"blank","teams":[{"id":"t1","name":"Core","kind":"platform","colorToken":"#10b981","serviceIds":["svc:a"]}]}`)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/valid-1", bytes.NewReader(valid)))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid draft, got %d (%s)", rec.Code, rec.Body.String())
	}

	badPayloads := []struct {
		name string
		body string
	}{
		{"negative shards", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"simProfile":{"shards":-1}}]}`},
		{"shards > 256", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"simProfile":{"shards":257}}]}`},
		{"hotShardSkew > 1", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"simProfile":{"hotShardSkew":1.1}}]}`},
		{"readRatio < 0", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"simProfile":{"readRatio":-0.1}}]}`},
		{"invalid role", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"simProfile":{"role":"standby"}}]}`},
		{"invalid presetId", `{"name":"X","addedNodes":[{"id":"n1","name":"DB","kind":"database","x":0,"y":0,"presetId":"bad preset!"}]}`},
		{"zone too long", `{"name":"X","addedContainers":[{"id":"c1","name":"PG","kind":"postgres","x":0,"y":0,"w":100,"h":100,"zone":"AZ-1234567890123456789012345678901"}]}`},
		{"negative timeoutMs", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","timeoutMs":-5}]}`},
		{"timeoutMs > 300000", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","timeoutMs":300001}]}`},
		{"cb threshold < 1", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"circuitBreaker":{"enabled":true,"errorThresholdPercent":0.5}}}]}`},
		{"cb threshold > 100", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"circuitBreaker":{"enabled":true,"errorThresholdPercent":101}}}]}`},
		{"cb invalid fallback", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"circuitBreaker":{"enabled":true,"fallback":"drop"}}}]}`},
		{"rl maxRps < 1", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"rateLimit":{"enabled":true,"maxRps":0}}}]}`},
		{"rl maxRps > 1e6", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"rateLimit":{"enabled":true,"maxRps":1000001}}}]}`},
		{"retry missing maxAttempts", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{}}}]}`},
		{"retry budget without maxAttempts", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{"budgetFraction":0.5}}}]}`},
		{"retry maxAttempts < 0", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{"maxAttempts":-1}}}]}`},
		{"retry maxAttempts > 5", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{"maxAttempts":6}}}]}`},
		{"retry budget < 0.05", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{"maxAttempts":2,"budgetFraction":0.049}}}]}`},
		{"retry budget > 1", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"retry":{"maxAttempts":2,"budgetFraction":1.05}}}]}`},
		{"bulkhead maxConcurrent < 1", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"bulkhead":{"enabled":true,"maxConcurrent":0}}}]}`},
		{"bulkhead maxConcurrent > 10000", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","resilience":{"bulkhead":{"enabled":true,"maxConcurrent":10001}}}]}`},
	}
	for _, tc := range badPayloads {
		r := httptest.NewRecorder()
		srv.ServeHTTP(r, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-res", strings.NewReader(tc.body)))
		if r.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d (%s)", tc.name, r.Code, r.Body.String())
		}
	}

	validWave21 := `{
		"name":"Valid Wave 2.1",
		"mode":"blank",
		"addedContainers":[{"id":"c1","name":"PG","kind":"postgres","x":0,"y":0,"w":220,"h":120,"presetId":"  object-storage  ","zone":"  AZ-1  ","simProfile":{"shards":4,"hotShardSkew":0,"readRatio":0,"role":"primary"}}],
		"addedNodes":[{"id":"n1","name":"API","kind":"service","x":0,"y":0,"presetId":"  api-gateway  ","zone":"  AZ-2  ","simProfile":{"capacityRps":500,"replicas":2}}],
		"addedEdges":[
			{"id":"e1","from":"n1","to":"c1","kind":"db","timeoutMs":250,"resilience":{"circuitBreaker":{"enabled":true,"errorThresholdPercent":30,"fallback":"degraded_ok"},"rateLimit":{"enabled":true,"maxRps":500},"retry":{"maxAttempts":2,"budgetFraction":0.05},"bulkhead":{"enabled":true,"maxConcurrent":64}}},
			{"id":"e2","from":"c1","to":"n1","kind":"replication","timeoutMs":0,"resilience":{"retry":{"maxAttempts":0,"budgetFraction":1}}}
		]
	}`
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/valid-w21", strings.NewReader(validWave21)))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid Wave 2.1 draft, got %d (%s)", rec.Code, rec.Body.String())
	}
	var savedW21 domain.DraftOverlay
	if err := json.Unmarshal(rec.Body.Bytes(), &savedW21); err != nil {
		t.Fatalf("decode saved Wave 2.1 draft: %v", err)
	}
	if savedW21.AddedContainers[0].PresetID != "object-storage" || savedW21.AddedContainers[0].Zone != "AZ-1" {
		t.Fatalf("expected trimmed container presetId/zone, got %+v", savedW21.AddedContainers[0])
	}
	if savedW21.AddedNodes[0].PresetID != "api-gateway" || savedW21.AddedNodes[0].Zone != "AZ-2" {
		t.Fatalf("expected trimmed node presetId/zone, got %+v", savedW21.AddedNodes[0])
	}
}

func TestSaveDraftZeroSimProfileRoundTrip(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	payload := `{
		"name":"Zero Profile Roundtrip",
		"mode":"blank",
		"addedContainers":[{"id":"c1","name":"Redis","kind":"redis","x":0,"y":0,"w":200,"h":100,"simProfile":{"capacityRps":1000,"baseLatencyMs":0,"cacheHitRate":0}}],
		"addedNodes":[{"id":"n1","name":"API","kind":"service","x":0,"y":0,"simProfile":{"baseLatencyMs":0,"cacheHitRate":0}}],
		"addedEdges":[]
	}`
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/zero-prof", strings.NewReader(payload)))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}

	raw := rec.Body.String()
	if !strings.Contains(raw, `"baseLatencyMs":0`) || !strings.Contains(raw, `"cacheHitRate":0`) {
		t.Fatalf("expected explicit zero fields to survive JSON serialization, got %s", raw)
	}

	var saved domain.DraftOverlay
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatalf("decode saved draft: %v", err)
	}
	cp := saved.AddedContainers[0].SimProfile
	if cp == nil || cp.BaseLatencyMs == nil || *cp.BaseLatencyMs != 0 || cp.CacheHitRate == nil || *cp.CacheHitRate != 0 {
		t.Fatalf("expected container baseLatencyMs=0 & cacheHitRate=0, got %+v", cp)
	}
	np := saved.AddedNodes[0].SimProfile
	if np == nil || np.BaseLatencyMs == nil || *np.BaseLatencyMs != 0 || np.CacheHitRate == nil || *np.CacheHitRate != 0 {
		t.Fatalf("expected node baseLatencyMs=0 & cacheHitRate=0, got %+v", np)
	}
}

func TestSaveDraftCapsAndEnums(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	enumCases := []struct {
		name string
		body string
	}{
		{"invalid container kind", `{"name":"X","addedContainers":[{"id":"c1","name":"DB","kind":"oracle","x":0,"y":0,"w":100,"h":100}]}`},
		{"invalid node kind", `{"name":"X","addedNodes":[{"id":"n1","name":"N","kind":"lambda","x":0,"y":0}]}`},
		{"invalid edge kind", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","kind":"grpc"}]}`},
		{"invalid edge direction", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","direction":"sideways"}]}`},
		{"empty container id", `{"name":"X","addedContainers":[{"id":" ","name":"DB","kind":"postgres","x":0,"y":0,"w":100,"h":100}]}`},
		{"overlong edge protocol", `{"name":"X","addedEdges":[{"id":"e1","from":"a","to":"b","protocol":"` + strings.Repeat("p", 65) + `"}]}`},
		{"overlong note text", `{"name":"X","notes":[{"id":"note1","text":"` + strings.Repeat("a", 10001) + `","x":0,"y":0}]}`},
	}
	for _, tc := range enumCases {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-enum", strings.NewReader(tc.body)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d (%s)", tc.name, rec.Code, rec.Body.String())
		}
	}

	makeContainers := make([]domain.DraftContainer, 2001)
	for i := range makeContainers {
		makeContainers[i] = domain.DraftContainer{ID: "c", Name: "C", Kind: "postgres"}
	}
	makeNodes := make([]domain.DraftNode, 2001)
	for i := range makeNodes {
		makeNodes[i] = domain.DraftNode{ID: "n", Name: "N", Kind: "service"}
	}
	makeEdges := make([]domain.DraftEdge, 4001)
	for i := range makeEdges {
		makeEdges[i] = domain.DraftEdge{ID: "e", From: "a", To: "b"}
	}
	makeNotes := make([]domain.DraftNote, 2001)
	for i := range makeNotes {
		makeNotes[i] = domain.DraftNote{ID: "note", Text: "ok"}
	}
	makePos := make(map[string]domain.NodePosition, 4001)
	for i := 0; i < 4001; i++ {
		makePos[fmt.Sprintf("k%d", i)] = domain.NodePosition{X: 1, Y: 2}
	}

	capCases := []struct {
		name  string
		draft domain.DraftOverlay
	}{
		{"addedContainers > 2000", domain.DraftOverlay{Name: "X", AddedContainers: makeContainers}},
		{"addedNodes > 2000", domain.DraftOverlay{Name: "X", AddedNodes: makeNodes}},
		{"addedEdges > 4000", domain.DraftOverlay{Name: "X", AddedEdges: makeEdges}},
		{"notes > 2000", domain.DraftOverlay{Name: "X", Notes: makeNotes}},
		{"positions > 4000", domain.DraftOverlay{Name: "X", Positions: makePos}},
	}
	for _, tc := range capCases {
		b, err := json.Marshal(tc.draft)
		if err != nil {
			t.Fatalf("%s: marshal: %v", tc.name, err)
		}
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/bad-cap", bytes.NewReader(b)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d (%s)", tc.name, rec.Code, rec.Body.String())
		}
	}
}
