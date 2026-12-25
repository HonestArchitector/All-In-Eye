package ingest

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

//go:embed showcase/*/*.yml showcase/*/*.yaml showcase/*/*.json
var showcaseFS embed.FS

// PlaygroundWorkspaces lists the IDs of all embedded read-only showcase workspaces in display order.
var PlaygroundWorkspaces = []string{
	"ecommerce-outbox",
	"fintech-k8s",
	"monolith-migration",
	"ai-streaming",
}

// SeedPlayground creates and populates the 4 embedded showcase workspaces idempotently.
// Topology and artifacts are written only when a workspace has no services or containers yet.
// Telemetry callbacks (when non-nil) are always invoked so in-memory telemetry buffers are warm on startup.
func SeedPlayground(
	ctx context.Context,
	repo store.Repository,
	recordSpans func(workspaceID string, spans []domain.TraceSpan),
	recordLogs func(workspaceID string, logs []domain.LogRecord),
) error {
	now := time.Now().UTC()

	if err := seedEcommerceOutbox(ctx, repo, recordSpans, recordLogs, now); err != nil {
		return fmt.Errorf("seed playground ecommerce-outbox: %w", err)
	}
	if err := seedFintechK8s(ctx, repo, recordSpans, recordLogs, now); err != nil {
		return fmt.Errorf("seed playground fintech-k8s: %w", err)
	}
	if err := seedMonolithMigration(ctx, repo, now); err != nil {
		return fmt.Errorf("seed playground monolith-migration: %w", err)
	}
	if err := seedAIStreaming(ctx, repo, recordSpans, recordLogs, now); err != nil {
		return fmt.Errorf("seed playground ai-streaming: %w", err)
	}
	return nil
}

func ensurePlaygroundWorkspace(ctx context.Context, repo store.Repository, ws domain.Workspace) (context.Context, bool, error) {
	if err := repo.CreateWorkspace(ctx, ws); err != nil && !errors.Is(err, store.ErrConflict) {
		return nil, false, err
	}
	wsCtx := store.WithWorkspace(ctx, ws.ID)
	topo, err := repo.GetTopology(wsCtx)
	if err != nil {
		return nil, false, err
	}
	empty := len(topo.Services) == 0 && len(topo.Containers) == 0
	return wsCtx, empty, nil
}

func readShowcase(path string) ([]byte, error) {
	return showcaseFS.ReadFile("showcase/" + path)
}

func seedEcommerceOutbox(
	ctx context.Context,
	repo store.Repository,
	recordSpans func(string, []domain.TraceSpan),
	recordLogs func(string, []domain.LogRecord),
	now time.Time,
) error {
	const wsID = "ecommerce-outbox"
	wsCtx, empty, err := ensurePlaygroundWorkspace(ctx, repo, domain.Workspace{
		ID:          wsID,
		Name:        "01 · E-Commerce Outbox",
		Description: "Event-driven microservices with Kafka, PostgreSQL Outbox/Inbox, Redis, OTLP & Iris",
	})
	if err != nil {
		return err
	}

	tracesRaw, err := readShowcase("01-ecommerce-outbox/otlp-traces.json")
	if err != nil {
		return err
	}
	logsRaw, err := readShowcase("01-ecommerce-outbox/otlp-logs.json")
	if err != nil {
		return err
	}
	metricsRaw, err := readShowcase("01-ecommerce-outbox/otlp-metrics.json")
	if err != nil {
		return err
	}
	if _, err := ParseOTLPMetrics(metricsRaw); err != nil {
		return fmt.Errorf("parse otlp-metrics: %w", err)
	}
	traceBatch, spans, _, err := ParseOTLPTracesAutoWithSpans("application/json", "", tracesRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-traces: %w", err)
	}
	logs, err := ParseOTLPLogs(logsRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-logs: %w", err)
	}
	shiftTelemetryTimes(spans, logs, now)

	if empty {
		composeV1, err := readShowcase("01-ecommerce-outbox/docker-compose.yml")
		if err != nil {
			return err
		}
		batchV1, err := ParseCompose(composeV1)
		if err != nil {
			return fmt.Errorf("parse docker-compose.yml: %w", err)
		}
		if err := repo.ApplyBatch(wsCtx, batchV1); err != nil {
			return err
		}
		if err := repo.ApplyBatch(wsCtx, traceBatch); err != nil {
			return err
		}
		if err := saveShowcaseServiceSnapshot(wsCtx, repo, "svc:order-service", "1.0.0", "01-ecommerce-outbox/iris-facts-order-service.json", now); err != nil {
			return err
		}
		if err := saveShowcaseServiceSnapshot(wsCtx, repo, "svc:payment-service", "1.0.0", "01-ecommerce-outbox/iris-facts-payment-service.json", now); err != nil {
			return err
		}
		if err := saveShowcaseFlow(wsCtx, repo, "flow-checkout", "01-ecommerce-outbox/user-flow-checkout.json", now); err != nil {
			return err
		}

		// Capture v1.0.0 baseline topology snapshot BEFORE applying docker-compose.v2.yml so Release Diff works out of the box.
		baseTopo, err := repo.GetTopology(wsCtx)
		if err != nil {
			return err
		}
		baselineSnap := domain.TopologySnapshot{
			TopologySnapshotMeta: domain.BuildSnapshotMeta("snap-ecommerce-v1-0-0", "v1.0.0 (baseline)", now.Add(-15*time.Minute), baseTopo),
			Topology:             baseTopo,
		}
		if err := repo.SaveTopologySnapshot(wsCtx, baselineSnap); err != nil {
			return err
		}

		composeV2, err := readShowcase("01-ecommerce-outbox/docker-compose.v2.yml")
		if err != nil {
			return err
		}
		batchV2, err := ParseCompose(composeV2)
		if err != nil {
			return fmt.Errorf("parse docker-compose.v2.yml: %w", err)
		}
		if err := repo.ApplyBatch(wsCtx, batchV2); err != nil {
			return err
		}
	}

	if recordSpans != nil && len(spans) > 0 {
		recordSpans(wsID, spans)
	}
	if recordLogs != nil && len(logs) > 0 {
		recordLogs(wsID, logs)
	}
	return nil
}

func seedFintechK8s(
	ctx context.Context,
	repo store.Repository,
	recordSpans func(string, []domain.TraceSpan),
	recordLogs func(string, []domain.LogRecord),
	now time.Time,
) error {
	const wsID = "fintech-k8s"
	wsCtx, empty, err := ensurePlaygroundWorkspace(ctx, repo, domain.Workspace{
		ID:          wsID,
		Name:        "02 · FinTech K8s & Cloud",
		Description: "Multi-domain Kubernetes platform with SEV-1 incident triage traces and logs",
	})
	if err != nil {
		return err
	}

	tracesRaw, err := readShowcase("02-fintech-k8s-cloud/otlp-incident-traces.json")
	if err != nil {
		return err
	}
	logsRaw, err := readShowcase("02-fintech-k8s-cloud/otlp-incident-logs.json")
	if err != nil {
		return err
	}
	traceBatch, spans, _, err := ParseOTLPTracesAutoWithSpans("application/json", "", tracesRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-incident-traces: %w", err)
	}
	logs, err := ParseOTLPLogs(logsRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-incident-logs: %w", err)
	}
	shiftTelemetryTimes(spans, logs, now)

	if empty {
		k8sRaw, err := readShowcase("02-fintech-k8s-cloud/k8s-manifests.yaml")
		if err != nil {
			return err
		}
		k8sBatch, err := ParseKubernetesYAML(k8sRaw)
		if err != nil {
			return fmt.Errorf("parse k8s-manifests.yaml: %w", err)
		}
		if err := repo.ApplyBatch(wsCtx, k8sBatch); err != nil {
			return err
		}
		if err := repo.ApplyBatch(wsCtx, traceBatch); err != nil {
			return err
		}
	}

	if recordSpans != nil && len(spans) > 0 {
		recordSpans(wsID, spans)
	}
	if recordLogs != nil && len(logs) > 0 {
		recordLogs(wsID, logs)
	}
	return nil
}

func seedMonolithMigration(ctx context.Context, repo store.Repository, now time.Time) error {
	const wsID = "monolith-migration"
	wsCtx, empty, err := ensurePlaygroundWorkspace(ctx, repo, domain.Workspace{
		ID:          wsID,
		Name:        "03 · Monolith Migration",
		Description: "Strangler Fig planning with Board Editor 2.0 (Fork + Blank) and Iris module cycles",
	})
	if err != nil {
		return err
	}
	if !empty {
		return nil
	}

	composeRaw, err := readShowcase("03-monolith-to-microservices/docker-compose.as-is.yml")
	if err != nil {
		return err
	}
	batch, err := ParseCompose(composeRaw)
	if err != nil {
		return fmt.Errorf("parse docker-compose.as-is.yml: %w", err)
	}
	if err := repo.ApplyBatch(wsCtx, batch); err != nil {
		return err
	}
	if err := saveShowcaseServiceSnapshot(wsCtx, repo, "svc:shop-monolith", "9.18.3", "03-monolith-to-microservices/iris-facts-monolith.json", now); err != nil {
		return err
	}
	if err := saveShowcaseDraft(wsCtx, repo, "plan-strangler-phase-1", "03-monolith-to-microservices/draft-migration-plan.json", now); err != nil {
		return err
	}
	if err := saveShowcaseDraft(wsCtx, repo, "blank-loyalty-greenfield", "03-monolith-to-microservices/draft-blank-greenfield.json", now); err != nil {
		return err
	}
	return nil
}

func seedAIStreaming(
	ctx context.Context,
	repo store.Repository,
	recordSpans func(string, []domain.TraceSpan),
	recordLogs func(string, []domain.LogRecord),
	now time.Time,
) error {
	const wsID = "ai-streaming"
	wsCtx, empty, err := ensurePlaygroundWorkspace(ctx, repo, domain.Workspace{
		ID:          wsID,
		Name:        "04 · AI & Data Streaming",
		Description: "Polyglot RAG pipeline with RabbitMQ, MongoDB, pgvector, Redis and live traces",
	})
	if err != nil {
		return err
	}

	tracesRaw, err := readShowcase("04-ai-data-streaming/otlp-ai-traces.json")
	if err != nil {
		return err
	}
	logsRaw, err := readShowcase("04-ai-data-streaming/otlp-ai-logs.json")
	if err != nil {
		return err
	}
	traceBatch, spans, _, err := ParseOTLPTracesAutoWithSpans("application/json", "", tracesRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-ai-traces: %w", err)
	}
	logs, err := ParseOTLPLogs(logsRaw)
	if err != nil {
		return fmt.Errorf("parse otlp-ai-logs: %w", err)
	}
	shiftTelemetryTimes(spans, logs, now)

	if empty {
		composeRaw, err := readShowcase("04-ai-data-streaming/docker-compose.yml")
		if err != nil {
			return err
		}
		batch, err := ParseCompose(composeRaw)
		if err != nil {
			return fmt.Errorf("parse docker-compose.yml: %w", err)
		}
		if err := repo.ApplyBatch(wsCtx, batch); err != nil {
			return err
		}
		if err := repo.ApplyBatch(wsCtx, traceBatch); err != nil {
			return err
		}
		if err := saveShowcaseFlow(wsCtx, repo, "flow-rag-pipeline", "04-ai-data-streaming/user-flow-rag.json", now); err != nil {
			return err
		}
	}

	if recordSpans != nil && len(spans) > 0 {
		recordSpans(wsID, spans)
	}
	if recordLogs != nil && len(logs) > 0 {
		recordLogs(wsID, logs)
	}
	return nil
}

func saveShowcaseServiceSnapshot(ctx context.Context, repo store.Repository, serviceID, version, path string, now time.Time) error {
	raw, err := readShowcase(path)
	if err != nil {
		return err
	}
	var env struct {
		Language string `json:"language"`
	}
	_ = json.Unmarshal(raw, &env)
	return repo.SaveSnapshot(ctx, domain.ServiceSnapshot{
		ServiceID: serviceID,
		Version:   version,
		Language:  env.Language,
		FactsJSON: raw,
		UpdatedAt: now,
	})
}

func saveShowcaseFlow(ctx context.Context, repo store.Repository, id, path string, now time.Time) error {
	raw, err := readShowcase(path)
	if err != nil {
		return err
	}
	var flow domain.UserFlow
	if err := json.Unmarshal(raw, &flow); err != nil {
		return fmt.Errorf("parse flow %s: %w", path, err)
	}
	flow.ID = id
	flow.UpdatedAt = now
	return repo.SaveUserFlow(ctx, flow)
}

func saveShowcaseDraft(ctx context.Context, repo store.Repository, id, path string, now time.Time) error {
	raw, err := readShowcase(path)
	if err != nil {
		return err
	}
	var draft domain.DraftOverlay
	if err := json.Unmarshal(raw, &draft); err != nil {
		return fmt.Errorf("parse draft %s: %w", path, err)
	}
	draft.ID = id
	draft.ShareToken = ""
	draft.IsShared = false
	if strings.TrimSpace(string(draft.Status)) == "" {
		draft.Status = domain.BoardStatusDraft
	}
	draft.UpdatedAt = now
	if draft.Comments != nil {
		for i := range draft.Comments {
			if draft.Comments[i].CreatedAt.IsZero() {
				draft.Comments[i].CreatedAt = now.Add(-time.Duration(len(draft.Comments)-i) * 10 * time.Minute)
			}
		}
	}
	return repo.SaveDraft(ctx, draft)
}

// shiftTelemetryTimes shifts all span and log timestamps uniformly so the latest event lands at now-2m,
// preserving exact relative spacing between spans and logs.
func shiftTelemetryTimes(spans []domain.TraceSpan, logs []domain.LogRecord, now time.Time) {
	var latest time.Time
	for _, sp := range spans {
		if sp.StartTime.After(latest) {
			latest = sp.StartTime
		}
	}
	for _, lr := range logs {
		if lr.Timestamp.After(latest) {
			latest = lr.Timestamp
		}
	}
	if latest.IsZero() {
		return
	}
	delta := now.Add(-2 * time.Minute).Sub(latest)
	for i := range spans {
		if !spans[i].StartTime.IsZero() {
			spans[i].StartTime = spans[i].StartTime.Add(delta)
		}
	}
	for i := range logs {
		if !logs[i].Timestamp.IsZero() {
			logs[i].Timestamp = logs[i].Timestamp.Add(delta)
		}
	}
}
