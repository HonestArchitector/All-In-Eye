package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func setupTestMCPServer(t *testing.T) (*Server, func()) {
	t.Helper()
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	ctx := context.Background()
	batch, snaps := ingest.DemoSeed()
	if err := repo.ApplyBatch(ctx, batch); err != nil {
		t.Fatalf("apply demo batch: %v", err)
	}
	for _, s := range snaps {
		if err := repo.SaveSnapshot(ctx, s); err != nil {
			t.Fatalf("save snapshot: %v", err)
		}
	}
	topo, err := repo.GetTopology(ctx)
	if err != nil {
		t.Fatalf("get topology: %v", err)
	}
	if err := repo.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta("rel-1", "v1.0.0", time.Now().UTC(), topo),
		Topology:             topo,
	}); err != nil {
		t.Fatalf("save release snapshot: %v", err)
	}

	return NewServer(&RepoSource{Repo: repo}), func() { _ = repo.Close() }
}

func TestMCPStdioInitializeAndTools(t *testing.T) {
	srv, cleanup := setupTestMCPServer(t)
	defer cleanup()

	requests := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_blast_radius","arguments":{"serviceId":"Service A"}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_service_architecture","arguments":{"serviceId":"Service A"}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"compare_releases","arguments":{"from":"rel-1","to":"live"}}}`,
		`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_findings","arguments":{}}}`,
	}, "\n") + "\n"

	var out bytes.Buffer
	if err := srv.ServeStdio(context.Background(), strings.NewReader(requests), &out); err != nil {
		t.Fatalf("ServeStdio error: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 6 {
		t.Fatalf("expected 6 JSON-RPC responses (notification skipped), got %d:\n%s", len(lines), out.String())
	}

	// Verify initialize
	var initResp rpcResponse
	if err := json.Unmarshal([]byte(lines[0]), &initResp); err != nil {
		t.Fatalf("decode init: %v", err)
	}
	if initResp.Error != nil {
		t.Fatalf("init error: %+v", initResp.Error)
	}

	// Verify tools/list has 5 tools
	var listResp struct {
		Result struct {
			Tools []toolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[1]), &listResp); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	if len(listResp.Result.Tools) != 5 {
		t.Fatalf("expected 5 MCP tools, got %d", len(listResp.Result.Tools))
	}

	// Verify get_blast_radius finds Service B via Order 1
	var blastResp struct {
		Result toolCallResult `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[2]), &blastResp); err != nil {
		t.Fatalf("decode blast radius: %v", err)
	}
	if blastResp.Result.IsError || len(blastResp.Result.Content) == 0 {
		t.Fatalf("unexpected blast radius result: %+v", blastResp.Result)
	}
	if !strings.Contains(blastResp.Result.Content[0].Text, "Service B") {
		t.Fatalf("expected Service B in blast radius output, got:\n%s", blastResp.Result.Content[0].Text)
	}

	// Verify get_service_architecture includes resourceBindings
	var archResp struct {
		Result toolCallResult `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[3]), &archResp); err != nil {
		t.Fatalf("decode service architecture: %v", err)
	}
	if archResp.Result.IsError || !strings.Contains(archResp.Result.Content[0].Text, "resourceBindings") {
		t.Fatalf("expected resourceBindings in architecture output, got: %+v", archResp.Result)
	}

	// Verify compare_releases
	var diffResp struct {
		Result toolCallResult `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[4]), &diffResp); err != nil {
		t.Fatalf("decode compare_releases: %v", err)
	}
	if diffResp.Result.IsError || !strings.Contains(diffResp.Result.Content[0].Text, `"addedEdges": 0`) {
		t.Fatalf("expected 0 diff between rel-1 and live, got: %+v", diffResp.Result)
	}
}

func TestHTTPSourceAuthAndWorkspaceHeaders(t *testing.T) {
	var gotAuth, gotWS string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotWS = r.Header.Get("X-Atlas-Workspace")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"schemaVersion":"1","services":[],"containers":[],"edges":[]}`))
	}))
	defer srv.Close()

	src := NewHTTPSource(srv.URL)
	src.Token = "mcp-secret-token"
	src.Workspace = "payments"

	if _, err := src.GetTopology(context.Background()); err != nil {
		t.Fatalf("GetTopology failed: %v", err)
	}
	if gotAuth != "Bearer mcp-secret-token" {
		t.Fatalf("expected Bearer auth header, got %q", gotAuth)
	}
	if gotWS != "payments" {
		t.Fatalf("expected X-Atlas-Workspace=payments, got %q", gotWS)
	}
}

func TestMCPCompactTopologySummaryAtScale(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := context.Background()
	now := time.Now().UTC()
	var batch domain.IngestBatch
	for i := 0; i < 85; i++ {
		owner := fmt.Sprintf("team-%d", i%5)
		if i%6 == 0 {
			owner = ""
		}
		batch.Services = append(batch.Services, domain.Service{
			ID:       fmt.Sprintf("svc:s-%02d", i),
			Name:     fmt.Sprintf("service-%02d", i),
			Domain:   fmt.Sprintf("domain-%d", i%4),
			Owner:    owner,
			Source:   domain.SourceOTLP,
			LastSeen: now,
		})
	}
	for db := 0; db < 8; db++ {
		cid := fmt.Sprintf("container:postgres:db-%d:app", db)
		batch.Containers = append(batch.Containers, domain.Container{
			ID:   cid,
			Name: fmt.Sprintf("PostgreSQL (db-%d/app)", db),
			Kind: domain.ContainerPostgres,
		})
		for tbl := 0; tbl < 25; tbl++ {
			batch.Resources = append(batch.Resources, domain.Resource{
				ID:          fmt.Sprintf("res:%s:tbl_%02d", cid, tbl),
				ContainerID: cid,
				Name:        fmt.Sprintf("tbl_%02d", tbl),
				Kind:        domain.ResourceTable,
			})
		}
	}
	batch.Containers = append(batch.Containers, domain.Container{ID: "container:kafka", Name: "Kafka", Kind: domain.ContainerKafka})
	for i := 0; i < 100; i++ {
		rid := fmt.Sprintf("res:container:kafka:topic-%03d", i)
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          rid,
			ContainerID: "container:kafka",
			Name:        fmt.Sprintf("topic-%03d", i),
			Kind:        domain.ResourceTopic,
		})
		batch.Edges = append(batch.Edges, domain.Edge{
			ID:        fmt.Sprintf("edge:svc:s-%02d:%s", i%85, rid),
			From:      fmt.Sprintf("svc:s-%02d", i%85),
			To:        rid,
			Kind:      domain.EdgeQueue,
			Direction: domain.DirectionOut,
			Count:     1,
			Source:    domain.SourceOTLP,
		})
		batch.Edges = append(batch.Edges, domain.Edge{
			ID:        fmt.Sprintf("edge:%s:svc:s-%02d", rid, (i+1)%85),
			From:      rid,
			To:        fmt.Sprintf("svc:s-%02d", (i+1)%85),
			Kind:      domain.EdgeQueue,
			Direction: domain.DirectionOut,
			Count:     1,
			Source:    domain.SourceOTLP,
		})
	}
	if err := repo.ApplyBatch(ctx, batch); err != nil {
		t.Fatalf("apply scale batch: %v", err)
	}

	srv := NewServer(&RepoSource{Repo: repo})
	reqs := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_topology_summary","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_blast_radius","arguments":{"serviceId":"svc:s-01"}}}`,
	}, "\n") + "\n"

	start := time.Now()
	var out bytes.Buffer
	if err := srv.ServeStdio(ctx, strings.NewReader(reqs), &out); err != nil {
		t.Fatalf("ServeStdio failed: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 1500*time.Millisecond {
		t.Fatalf("MCP scale queries took %v (> 1500ms)", elapsed)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 responses, got %d", len(lines))
	}

	var sumResp struct {
		Result toolCallResult `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[0]), &sumResp); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	sumText := sumResp.Result.Content[0].Text
	if len(sumText) >= 16*1024 {
		t.Fatalf("expected compact summary < 16 KiB, got %d bytes", len(sumText))
	}
	for _, want := range []string{`"counts"`, `"domains"`, `"containers"`, `"unownedServices"`} {
		if !strings.Contains(sumText, want) {
			t.Fatalf("expected %s in compact summary, got:\n%s", want, sumText)
		}
	}

	var brResp struct {
		Result toolCallResult `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[1]), &brResp); err != nil {
		t.Fatalf("decode blast radius: %v", err)
	}
	if !strings.Contains(brResp.Result.Content[0].Text, `"affectedOwners"`) {
		t.Fatalf("expected affectedOwners in blast radius response, got:\n%s", brResp.Result.Content[0].Text)
	}
}
