package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const defaultStaticPlaygroundWorkspace = "ecommerce-outbox"

type staticPlaygroundIndex struct {
	AuthStatus       json.RawMessage `json:"authStatus"`
	AuthMe           json.RawMessage `json:"authMe"`
	Workspaces       json.RawMessage `json:"workspaces"`
	DefaultWorkspace string          `json:"defaultWorkspace"`
}

type staticPlaygroundWorkspace struct {
	Topology         json.RawMessage            `json:"topology"`
	Layout           json.RawMessage            `json:"layout"`
	Heuristics       json.RawMessage            `json:"heuristics"`
	Bindings         json.RawMessage            `json:"bindings"`
	Drafts           json.RawMessage            `json:"drafts"`
	DraftVersions    map[string]json.RawMessage `json:"draftVersions"`
	Flows            json.RawMessage            `json:"flows"`
	Snapshots        json.RawMessage            `json:"snapshots"`
	Diffs            map[string]json.RawMessage `json:"diffs"`
	ChangeFeed       json.RawMessage            `json:"changeFeed"`
	DigestPreviews   map[string]json.RawMessage `json:"digestPreviews"`
	ServiceSnapshots map[string]json.RawMessage `json:"serviceSnapshots"`
	Telemetry        staticPlaygroundTelemetry  `json:"telemetry"`
}

type staticPlaygroundTelemetry struct {
	Summary          json.RawMessage            `json:"summary"`
	Traces           json.RawMessage            `json:"traces"`
	TraceDetails     map[string]json.RawMessage `json:"traceDetails"`
	Logs             json.RawMessage            `json:"logs"`
	Errors           json.RawMessage            `json:"errors"`
	MetricsAll       json.RawMessage            `json:"metricsAll"`
	MetricsByService map[string]json.RawMessage `json:"metricsByService"`
}

// ExportStaticPlayground seeds an ephemeral in-memory playground server with all
// showcase workspaces and writes a deterministic read-only JSON and SVG bundle to outDir.
func ExportStaticPlayground(ctx context.Context, outDir string) error {
	outDir = strings.TrimSpace(outDir)
	if outDir == "" {
		return fmt.Errorf("export static playground: output directory is required")
	}

	repo, err := store.Open(":memory:")
	if err != nil {
		return fmt.Errorf("export static playground: open memory store: %w", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetPlaygroundMode(true)

	if err := ingest.SeedPlayground(
		ctx,
		repo,
		func(wsID string, spans []domain.TraceSpan) {
			srv.RecordDemoTelemetry(wsID, spans, nil)
		},
		func(wsID string, logs []domain.LogRecord) {
			srv.RecordDemoTelemetry(wsID, nil, logs)
		},
	); err != nil {
		return fmt.Errorf("export static playground: seed workspaces: %w", err)
	}

	wsDir := filepath.Join(outDir, "workspaces")
	embedDir := filepath.Join(outDir, "embed")
	for _, dir := range []string{outDir, wsDir, embedDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("export static playground: mkdir %s: %w", dir, err)
		}
	}

	get := func(target, workspaceID string) ([]byte, error) {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		if workspaceID != "" {
			req.Header.Set("X-Atlas-Workspace", workspaceID)
		}
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			return nil, fmt.Errorf("GET %s (workspace=%q) returned %d: %s", target, workspaceID, rec.Code, strings.TrimSpace(rec.Body.String()))
		}
		return rec.Body.Bytes(), nil
	}

	authStatusRaw, err := get("/api/auth/status", "")
	if err != nil {
		return fmt.Errorf("export static playground: %w", err)
	}
	authMeRaw, err := get("/api/auth/me", "")
	if err != nil {
		return fmt.Errorf("export static playground: %w", err)
	}
	workspacesBody, err := get("/api/workspaces", "")
	if err != nil {
		return fmt.Errorf("export static playground: %w", err)
	}
	var workspacesEnv struct {
		Workspaces json.RawMessage `json:"workspaces"`
	}
	if err := json.Unmarshal(workspacesBody, &workspacesEnv); err != nil {
		return fmt.Errorf("export static playground: decode workspaces: %w", err)
	}

	index := staticPlaygroundIndex{
		AuthStatus:       json.RawMessage(authStatusRaw),
		AuthMe:           json.RawMessage(authMeRaw),
		Workspaces:       ensureJSONArray(workspacesEnv.Workspaces),
		DefaultWorkspace: defaultStaticPlaygroundWorkspace,
	}
	if err := writeCompactJSON(filepath.Join(outDir, "index.json"), index); err != nil {
		return fmt.Errorf("export static playground: write index.json: %w", err)
	}

	for _, wsID := range ingest.PlaygroundWorkspaces {
		wsBundle, err := exportStaticWorkspace(wsID, get)
		if err != nil {
			return fmt.Errorf("export static playground: workspace %s: %w", wsID, err)
		}
		if err := writeCompactJSON(filepath.Join(wsDir, wsID+".json"), wsBundle); err != nil {
			return fmt.Errorf("export static playground: write workspace %s: %w", wsID, err)
		}

		for _, theme := range []string{"dark", "light"} {
			svgTarget := "/api/embed/svg?workspace=" + url.QueryEscape(wsID) + "&theme=" + url.QueryEscape(theme)
			svgBytes, err := get(svgTarget, "")
			if err != nil {
				return fmt.Errorf("export static playground: embed svg (%s/%s): %w", wsID, theme, err)
			}
			svgPath := filepath.Join(embedDir, wsID+"-"+theme+".svg")
			if err := os.WriteFile(svgPath, svgBytes, 0o644); err != nil {
				return fmt.Errorf("export static playground: write %s: %w", svgPath, err)
			}
		}
	}

	return nil
}

func exportStaticWorkspace(wsID string, get func(target, workspaceID string) ([]byte, error)) (staticPlaygroundWorkspace, error) {
	topoRaw, err := get("/api/topology", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var topo domain.Topology
	if err := json.Unmarshal(topoRaw, &topo); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode topology: %w", err)
	}

	layoutRaw, err := get("/api/layout", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	heuristicsRaw, err := get("/api/heuristics", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	bindingsRaw, err := get("/api/bindings", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	draftsRaw, err := get("/api/drafts", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}

	var drafts []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(ensureJSONArray(draftsRaw), &drafts); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode drafts: %w", err)
	}
	draftVersions := make(map[string]json.RawMessage, len(drafts))
	for _, d := range drafts {
		if d.ID == "" {
			continue
		}
		verBody, err := get("/api/drafts/"+url.PathEscape(d.ID)+"/versions", wsID)
		if err != nil {
			return staticPlaygroundWorkspace{}, err
		}
		var verEnv struct {
			Versions json.RawMessage `json:"versions"`
		}
		if err := json.Unmarshal(verBody, &verEnv); err != nil {
			return staticPlaygroundWorkspace{}, fmt.Errorf("decode draft versions for %s: %w", d.ID, err)
		}
		draftVersions[d.ID] = ensureJSONArray(verEnv.Versions)
	}

	flowsBody, err := get("/api/flows", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var flowsEnv struct {
		Flows json.RawMessage `json:"flows"`
	}
	if err := json.Unmarshal(flowsBody, &flowsEnv); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode flows: %w", err)
	}

	snapsBody, err := get("/api/snapshots", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var snapsEnv struct {
		Snapshots json.RawMessage `json:"snapshots"`
	}
	if err := json.Unmarshal(snapsBody, &snapsEnv); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode snapshots: %w", err)
	}
	var snaps []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(ensureJSONArray(snapsEnv.Snapshots), &snaps); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode snapshot ids: %w", err)
	}

	diffs := make(map[string]json.RawMessage)
	digestPreviews := make(map[string]json.RawMessage)

	defaultDigestRaw, err := get("/api/drift/digest/preview", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	digestPreviews[""] = json.RawMessage(defaultDigestRaw)

	addDiffAndDigest := func(fromID, toID string) error {
		key := fromID + "|" + toID
		q := "from=" + url.QueryEscape(fromID) + "&to=" + url.QueryEscape(toID)
		diffRaw, err := get("/api/diff?"+q, wsID)
		if err != nil {
			return err
		}
		diffs[key] = json.RawMessage(diffRaw)

		digestRaw, err := get("/api/drift/digest/preview?"+q, wsID)
		if err != nil {
			return err
		}
		digestPreviews[key] = json.RawMessage(digestRaw)
		return nil
	}

	for _, snap := range snaps {
		if snap.ID == "" {
			continue
		}
		if err := addDiffAndDigest(snap.ID, "live"); err != nil {
			return staticPlaygroundWorkspace{}, err
		}
		for _, other := range snaps {
			if other.ID == "" || other.ID == snap.ID {
				continue
			}
			if err := addDiffAndDigest(snap.ID, other.ID); err != nil {
				return staticPlaygroundWorkspace{}, err
			}
		}
	}

	changeFeedRaw, err := get("/api/drift/feed?limit=20", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}

	serviceSnapshots := make(map[string]json.RawMessage)
	for _, svc := range topo.Services {
		if !svc.HasSnapshot || svc.ID == "" {
			continue
		}
		snapRaw, err := get("/api/services/"+url.PathEscape(svc.ID)+"/snapshot", wsID)
		if err != nil {
			return staticPlaygroundWorkspace{}, err
		}
		serviceSnapshots[svc.ID] = json.RawMessage(snapRaw)
	}

	summaryRaw, err := get("/api/telemetry/summary", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}

	tracesBody, err := get("/api/telemetry/traces?limit=200", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var tracesEnv struct {
		Traces json.RawMessage `json:"traces"`
	}
	if err := json.Unmarshal(tracesBody, &tracesEnv); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode traces: %w", err)
	}
	var traceItems []struct {
		TraceID string `json:"traceId"`
	}
	tracesArr := ensureJSONArray(tracesEnv.Traces)
	if err := json.Unmarshal(tracesArr, &traceItems); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode trace ids: %w", err)
	}
	traceDetails := make(map[string]json.RawMessage, len(traceItems))
	for _, tr := range traceItems {
		if tr.TraceID == "" {
			continue
		}
		detailRaw, err := get("/api/telemetry/traces/"+url.PathEscape(tr.TraceID), wsID)
		if err != nil {
			return staticPlaygroundWorkspace{}, err
		}
		traceDetails[tr.TraceID] = json.RawMessage(detailRaw)
	}

	logsBody, err := get("/api/telemetry/logs?limit=500", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var logsEnv struct {
		Logs json.RawMessage `json:"logs"`
	}
	if err := json.Unmarshal(logsBody, &logsEnv); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode logs: %w", err)
	}

	errorsBody, err := get("/api/telemetry/errors?limit=200", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	var errorsEnv struct {
		Errors json.RawMessage `json:"errors"`
	}
	if err := json.Unmarshal(errorsBody, &errorsEnv); err != nil {
		return staticPlaygroundWorkspace{}, fmt.Errorf("decode errors: %w", err)
	}

	metricsAllRaw, err := get("/api/telemetry/metrics", wsID)
	if err != nil {
		return staticPlaygroundWorkspace{}, err
	}
	metricsByService := make(map[string]json.RawMessage, len(topo.Services))
	for _, svc := range topo.Services {
		if svc.ID == "" {
			continue
		}
		metricsRaw, err := get("/api/telemetry/metrics?service="+url.QueryEscape(svc.ID), wsID)
		if err != nil {
			return staticPlaygroundWorkspace{}, err
		}
		metricsByService[svc.ID] = json.RawMessage(metricsRaw)
	}

	return staticPlaygroundWorkspace{
		Topology:         json.RawMessage(topoRaw),
		Layout:           json.RawMessage(layoutRaw),
		Heuristics:       ensureJSONArray(heuristicsRaw),
		Bindings:         ensureJSONArray(bindingsRaw),
		Drafts:           ensureJSONArray(draftsRaw),
		DraftVersions:    draftVersions,
		Flows:            ensureJSONArray(flowsEnv.Flows),
		Snapshots:        ensureJSONArray(snapsEnv.Snapshots),
		Diffs:            diffs,
		ChangeFeed:       json.RawMessage(changeFeedRaw),
		DigestPreviews:   digestPreviews,
		ServiceSnapshots: serviceSnapshots,
		Telemetry: staticPlaygroundTelemetry{
			Summary:          json.RawMessage(summaryRaw),
			Traces:           tracesArr,
			TraceDetails:     traceDetails,
			Logs:             ensureJSONArray(logsEnv.Logs),
			Errors:           ensureJSONArray(errorsEnv.Errors),
			MetricsAll:       json.RawMessage(metricsAllRaw),
			MetricsByService: metricsByService,
		},
	}, nil
}

func ensureJSONArray(raw json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage("[]")
	}
	return json.RawMessage(trimmed)
}

func writeCompactJSON(path string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o644)
}
