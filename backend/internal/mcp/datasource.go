package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

// DataSource abstracts how the MCP server reads All In Eye data (direct SQLite or remote HTTP API).
type DataSource interface {
	GetTopology(ctx context.Context) (domain.Topology, error)
	GetHeuristics(ctx context.Context) ([]domain.HeuristicFinding, error)
	GetBindings(ctx context.Context) ([]domain.ResourceBinding, error)
	GetServiceSnapshot(ctx context.Context, serviceID string) (domain.ServiceSnapshot, error)
	ListTopologySnapshots(ctx context.Context) ([]domain.TopologySnapshotMeta, error)
	GetTopologyDiff(ctx context.Context, fromID, toID string) (domain.TopologyDiff, error)
}

// RepoSource reads directly from a store.Repository (e.g. local SQLite database).
type RepoSource struct {
	Repo store.Repository
}

func (s *RepoSource) GetTopology(ctx context.Context) (domain.Topology, error) {
	return s.Repo.GetTopology(ctx)
}

func (s *RepoSource) GetHeuristics(ctx context.Context) ([]domain.HeuristicFinding, error) {
	topo, err := s.Repo.GetTopology(ctx)
	if err != nil {
		return nil, err
	}
	return domain.AnalyzeHeuristics(topo), nil
}

func (s *RepoSource) GetBindings(ctx context.Context) ([]domain.ResourceBinding, error) {
	topo, err := s.Repo.GetTopology(ctx)
	if err != nil {
		return nil, err
	}
	snaps, err := s.Repo.ListSnapshots(ctx)
	if err != nil {
		return nil, err
	}
	return domain.ExtractResourceBindings(topo, snaps), nil
}

func (s *RepoSource) GetServiceSnapshot(ctx context.Context, serviceID string) (domain.ServiceSnapshot, error) {
	return s.Repo.GetSnapshot(ctx, serviceID)
}

func (s *RepoSource) ListTopologySnapshots(ctx context.Context) ([]domain.TopologySnapshotMeta, error) {
	return s.Repo.ListTopologySnapshots(ctx)
}

func (s *RepoSource) GetTopologyDiff(ctx context.Context, fromID, toID string) (domain.TopologyDiff, error) {
	if toID == "" {
		toID = "live"
	}
	resolve := func(ref string) (domain.TopologyDiffRef, domain.Topology, error) {
		if ref == "live" {
			topo, err := s.Repo.GetTopology(ctx)
			if err != nil {
				return domain.TopologyDiffRef{}, domain.Topology{}, err
			}
			return domain.TopologyDiffRef{ID: "live", Label: "Live"}, topo, nil
		}
		snap, err := s.Repo.GetTopologySnapshot(ctx, ref)
		if err != nil {
			return domain.TopologyDiffRef{}, domain.Topology{}, err
		}
		return domain.TopologyDiffRef{ID: snap.ID, Label: snap.Label}, snap.Topology, nil
	}
	fromRef, baseTopo, err := resolve(fromID)
	if err != nil {
		return domain.TopologyDiff{}, err
	}
	toRef, targetTopo, err := resolve(toID)
	if err != nil {
		return domain.TopologyDiff{}, err
	}
	return domain.DiffTopologies(fromRef, toRef, baseTopo, targetTopo), nil
}

// HTTPSource reads from a running All In Eye HTTP server.
type HTTPSource struct {
	BaseURL string
	Client  *http.Client
}

func NewHTTPSource(baseURL string) *HTTPSource {
	return &HTTPSource{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Client:  &http.Client{Timeout: 10 * time.Second},
	}
}

func (h *HTTPSource) getJSON(ctx context.Context, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.BaseURL+path, nil)
	if err != nil {
		return err
	}
	resp, err := h.Client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound {
		return store.ErrNotFound
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("atlas API %s returned HTTP %d", path, resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(dst)
}

func (h *HTTPSource) GetTopology(ctx context.Context) (domain.Topology, error) {
	var topo domain.Topology
	err := h.getJSON(ctx, "/api/topology", &topo)
	return topo, err
}

func (h *HTTPSource) GetHeuristics(ctx context.Context) ([]domain.HeuristicFinding, error) {
	var findings []domain.HeuristicFinding
	err := h.getJSON(ctx, "/api/heuristics", &findings)
	return findings, err
}

func (h *HTTPSource) GetBindings(ctx context.Context) ([]domain.ResourceBinding, error) {
	var bindings []domain.ResourceBinding
	err := h.getJSON(ctx, "/api/bindings", &bindings)
	return bindings, err
}

func (h *HTTPSource) GetServiceSnapshot(ctx context.Context, serviceID string) (domain.ServiceSnapshot, error) {
	var snap domain.ServiceSnapshot
	err := h.getJSON(ctx, "/api/services/"+url.PathEscape(serviceID)+"/snapshot", &snap)
	return snap, err
}

func (h *HTTPSource) ListTopologySnapshots(ctx context.Context) ([]domain.TopologySnapshotMeta, error) {
	var payload struct {
		Snapshots []domain.TopologySnapshotMeta `json:"snapshots"`
	}
	if err := h.getJSON(ctx, "/api/snapshots", &payload); err != nil {
		return nil, err
	}
	return payload.Snapshots, nil
}

func (h *HTTPSource) GetTopologyDiff(ctx context.Context, fromID, toID string) (domain.TopologyDiff, error) {
	if fromID == "" {
		return domain.TopologyDiff{}, errors.New("from snapshot id is required")
	}
	if toID == "" {
		toID = "live"
	}
	q := url.Values{}
	q.Set("from", fromID)
	q.Set("to", toID)
	var diff domain.TopologyDiff
	err := h.getJSON(ctx, "/api/diff?"+q.Encode(), &diff)
	return diff, err
}
