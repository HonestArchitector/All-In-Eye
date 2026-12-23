package api

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func TestTopologyETagGzipDomainAndWindow(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	now := time.Now().UTC()
	old := now.Add(-48 * time.Hour)
	err = repo.ApplyBatch(context.Background(), domain.IngestBatch{
		Services: []domain.Service{
			{
				ID: "svc:orders", Name: "orders", Domain: "commerce", Source: domain.SourceOTLP, LastSeen: now,
				Catalog: &domain.ServiceCatalog{Tier: "Tier-1", RepoURL: "https://github.com/org/orders"},
			},
			{
				ID: "svc:legacy", Name: "legacy", Domain: "billing", Source: domain.SourceOTLP, LastSeen: old,
			},
		},
		Edges: []domain.Edge{
			{
				ID: "edge:orders:legacy", From: "svc:orders", To: "svc:legacy",
				Kind: domain.EdgeHTTP, Direction: domain.DirectionOut,
				AvgLatencyMs: 12.5, P95LatencyMs: 42.0, ErrorCount: 1, Count: 10, RPS: 25.0,
				Source: domain.SourceOTLP,
			},
		},
	})
	if err != nil {
		t.Fatalf("ApplyBatch: %v", err)
	}

	srv := NewServer(repo)

	// 1. Gzip + ETag response
	req1 := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req1.Header.Set("Accept-Encoding", "gzip")
	rec1 := httptest.NewRecorder()
	srv.ServeHTTP(rec1, req1)

	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec1.Code)
	}
	if rec1.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", rec1.Header().Get("Content-Encoding"))
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected non-empty ETag")
	}

	gr, err := gzip.NewReader(rec1.Body)
	if err != nil {
		t.Fatalf("gunzip response: %v", err)
	}
	raw, _ := io.ReadAll(gr)
	_ = gr.Close()

	var topo domain.Topology
	if err := json.Unmarshal(raw, &topo); err != nil {
		t.Fatalf("unmarshal topology: %v", err)
	}
	if len(topo.Services) != 2 {
		t.Fatalf("expected 2 services, got %d", len(topo.Services))
	}
	if topo.Services[0].Catalog == nil && topo.Services[1].Catalog == nil {
		t.Fatalf("expected catalog metadata to round-trip")
	}
	if len(topo.Edges) != 1 || topo.Edges[0].ErrorRate != 10 || topo.Edges[0].P95LatencyMs != 42 {
		t.Fatalf("expected RED metrics on edge, got %+v", topo.Edges)
	}

	// 2. Conditional GET with matching ETag -> 304 Not Modified
	req304 := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	srv.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", rec304.Code)
	}

	// 3. Domain filter (?domain=commerce)
	reqDom := httptest.NewRequest(http.MethodGet, "/api/topology?domain=commerce", nil)
	recDom := httptest.NewRecorder()
	srv.ServeHTTP(recDom, reqDom)
	var domTopo domain.Topology
	_ = json.Unmarshal(recDom.Body.Bytes(), &domTopo)
	if len(domTopo.Services) != 1 || domTopo.Services[0].ID != "svc:orders" {
		t.Fatalf("expected only commerce service, got %+v", domTopo.Services)
	}

	// 4. Time window filter (?window=24h&hideStale=true)
	reqWin := httptest.NewRequest(http.MethodGet, "/api/topology?window=24h&hideStale=true", nil)
	recWin := httptest.NewRecorder()
	srv.ServeHTTP(recWin, reqWin)
	var winTopo domain.Topology
	_ = json.Unmarshal(recWin.Body.Bytes(), &winTopo)
	if len(winTopo.Services) != 1 || winTopo.Services[0].ID != "svc:orders" {
		t.Fatalf("expected only active service in 24h window, got %+v", winTopo.Services)
	}
}
