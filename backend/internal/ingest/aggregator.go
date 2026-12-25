package ingest

import (
	"context"
	"math"
	"sync"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

// BatchAggregator buffers and deduplicates high-throughput OTLP IngestBatches in memory
// per workspace, flushing merged batches to the store on a periodic window or threshold.
type BatchAggregator struct {
	repo                store.Repository
	flushInterval       time.Duration
	maxPending          int
	maxBufferedEntities int
	maxWorkspaces       int
	onError             func(error)
	onFlush             func(workspaceID string, batch domain.IngestBatch, dur time.Duration)

	mu      sync.Mutex
	buffers map[string]*workspaceBuffer
	pending int

	flushCh chan struct{}
	stopCh  chan struct{}
	wg      sync.WaitGroup
	closed  bool
}

type workspaceBuffer struct {
	services   map[string]domain.Service
	containers map[string]domain.Container
	resources  map[string]domain.Resource
	edges      map[string]domain.Edge
}

func (b *workspaceBuffer) entityCount() int {
	return len(b.services) + len(b.containers) + len(b.resources) + len(b.edges)
}

func newWorkspaceBuffer() *workspaceBuffer {
	return &workspaceBuffer{
		services:   make(map[string]domain.Service),
		containers: make(map[string]domain.Container),
		resources:  make(map[string]domain.Resource),
		edges:      make(map[string]domain.Edge),
	}
}

// AggregatorOptions configures BatchAggregator.
type AggregatorOptions struct {
	FlushInterval       time.Duration
	MaxPending          int
	FlushWorkers        int
	MaxBufferedEntities int
	MaxWorkspaces       int
	OnError             func(error)
	OnFlush             func(workspaceID string, batch domain.IngestBatch, dur time.Duration)
}

// NewBatchAggregator creates and starts a bounded-concurrency background BatchAggregator.
func NewBatchAggregator(repo store.Repository, opts AggregatorOptions) *BatchAggregator {
	if opts.FlushInterval <= 0 {
		opts.FlushInterval = 3 * time.Second
	}
	if opts.MaxPending <= 0 {
		opts.MaxPending = 500
	}
	if opts.FlushWorkers <= 0 {
		opts.FlushWorkers = 1
	} else if opts.FlushWorkers > 4 {
		opts.FlushWorkers = 4
	}
	if opts.MaxBufferedEntities <= 0 {
		opts.MaxBufferedEntities = 10000
	}
	if opts.MaxWorkspaces <= 0 {
		opts.MaxWorkspaces = 256
	}
	a := &BatchAggregator{
		repo:                repo,
		flushInterval:       opts.FlushInterval,
		maxPending:          opts.MaxPending,
		maxBufferedEntities: opts.MaxBufferedEntities,
		maxWorkspaces:       opts.MaxWorkspaces,
		onError:             opts.OnError,
		onFlush:             opts.OnFlush,
		buffers:             make(map[string]*workspaceBuffer),
		flushCh:             make(chan struct{}, 1),
		stopCh:              make(chan struct{}),
	}
	for i := 0; i < opts.FlushWorkers; i++ {
		a.wg.Add(1)
		go a.loop()
	}
	return a
}

// Add merges batch into the in-memory workspace buffer. If the pending count hits MaxPending,
// a non-blocking flush signal is sent to the bounded worker pool.
func (a *BatchAggregator) Add(workspaceID string, batch domain.IngestBatch) {
	if workspaceID == "" {
		workspaceID = domain.DefaultWorkspaceID
	}
	if len(batch.Services) == 0 && len(batch.Containers) == 0 && len(batch.Resources) == 0 && len(batch.Edges) == 0 {
		return
	}

	a.mu.Lock()
	buf, ok := a.buffers[workspaceID]
	if !ok {
		if len(a.buffers) >= a.maxWorkspaces {
			a.mu.Unlock()
			return
		}
		buf = newWorkspaceBuffer()
		a.buffers[workspaceID] = buf
	}
	mergeIntoBuffer(buf, batch, a.maxBufferedEntities)
	a.pending++
	shouldFlush := a.pending >= a.maxPending
	a.mu.Unlock()

	if shouldFlush {
		select {
		case a.flushCh <- struct{}{}:
		default:
		}
	}
}

// Flush atomically swaps out all buffered workspace batches and writes them to the repository.
func (a *BatchAggregator) Flush(ctx context.Context) error {
	a.mu.Lock()
	if len(a.buffers) == 0 {
		a.mu.Unlock()
		return nil
	}
	snapshot := a.buffers
	a.buffers = make(map[string]*workspaceBuffer)
	a.pending = 0
	a.mu.Unlock()

	var firstErr error
	for wsID, buf := range snapshot {
		batch := buf.toBatch()
		if len(batch.Services) == 0 && len(batch.Containers) == 0 && len(batch.Resources) == 0 && len(batch.Edges) == 0 {
			continue
		}
		start := time.Now()
		wsCtx := store.WithWorkspace(ctx, wsID)
		if err := a.repo.ApplyBatch(wsCtx, batch); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			if a.onError != nil {
				a.onError(err)
			}
			continue
		}
		if a.onFlush != nil {
			a.onFlush(wsID, batch, time.Since(start))
		}
	}
	return firstErr
}

// Close stops the background flush workers and guarantees a final flush before returning.
func (a *BatchAggregator) Close(ctx context.Context) error {
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil
	}
	a.closed = true
	close(a.stopCh)
	a.mu.Unlock()

	a.wg.Wait()
	return a.Flush(ctx)
}

func (a *BatchAggregator) loop() {
	defer a.wg.Done()
	ticker := time.NewTicker(a.flushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-a.stopCh:
			return
		case <-ticker.C:
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			_ = a.Flush(ctx)
			cancel()
		case <-a.flushCh:
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			_ = a.Flush(ctx)
			cancel()
		}
	}
}

func mergeIntoBuffer(buf *workspaceBuffer, batch domain.IngestBatch, maxEntities int) {
	for _, svc := range batch.Services {
		if existing, ok := buf.services[svc.ID]; ok {
			if svc.Name != "" {
				existing.Name = svc.Name
			}
			if svc.Language != "" {
				existing.Language = svc.Language
			}
			if svc.Owner != "" {
				existing.Owner = svc.Owner
			}
			if svc.Domain != "" {
				existing.Domain = svc.Domain
			}
			if svc.Catalog != nil {
				existing.Catalog = svc.Catalog
			}
			if svc.Health != "" {
				existing.Health = svc.Health
			}
			if svc.AvgLatencyMs > 0 {
				existing.AvgLatencyMs = svc.AvgLatencyMs
			}
			if svc.Throughput != "" {
				existing.Throughput = svc.Throughput
			}
			if svc.LastSeen.After(existing.LastSeen) {
				existing.LastSeen = svc.LastSeen
			}
			if svc.Source != "" {
				existing.Source = svc.Source
			}
			buf.services[svc.ID] = existing
		} else if maxEntities <= 0 || buf.entityCount() < maxEntities {
			buf.services[svc.ID] = svc
		}
	}

	for _, c := range batch.Containers {
		if _, ok := buf.containers[c.ID]; ok || maxEntities <= 0 || buf.entityCount() < maxEntities {
			buf.containers[c.ID] = c
		}
	}

	for _, r := range batch.Resources {
		if existing, ok := buf.resources[r.ID]; ok {
			existing.OwnerServices = mergeUniqueStrings(existing.OwnerServices, r.OwnerServices, maxOwnerServicesPerResource)
			buf.resources[r.ID] = existing
		} else if maxEntities <= 0 || buf.entityCount() < maxEntities {
			cp := r
			cp.OwnerServices = mergeUniqueStrings(nil, r.OwnerServices, maxOwnerServicesPerResource)
			buf.resources[r.ID] = cp
		}
	}

	for _, e := range batch.Edges {
		if existing, ok := buf.edges[e.ID]; ok {
			addCount := e.Count
			if addCount <= 0 {
				addCount = 1
			}
			totalCount := existing.Count + addCount
			if e.AvgLatencyMs > 0 && totalCount > 0 {
				weighted := (existing.AvgLatencyMs*float64(existing.Count) + e.AvgLatencyMs*float64(addCount)) / float64(totalCount)
				existing.AvgLatencyMs = math.Round(weighted*100) / 100
			}
			existing.Count = totalCount
			existing.ErrorCount += e.ErrorCount
			if existing.Count > 0 && existing.ErrorCount > 0 {
				existing.ErrorRate = math.Round((float64(existing.ErrorCount)/float64(existing.Count))*10000) / 100
			}
			if e.P95LatencyMs > existing.P95LatencyMs {
				existing.P95LatencyMs = e.P95LatencyMs
			}
			if e.RPS > 0 {
				existing.RPS = e.RPS
			}
			if existing.Direction != e.Direction && e.Direction != "" {
				existing.Direction = domain.DirectionBoth
			}
			if existing.Protocol == "" && e.Protocol != "" {
				existing.Protocol = e.Protocol
			}
			existing.Operations = mergeUniqueStrings(existing.Operations, e.Operations, maxOperationsPerEdge)
			buf.edges[e.ID] = existing
		} else if maxEntities <= 0 || buf.entityCount() < maxEntities {
			cp := e
			if cp.Count <= 0 {
				cp.Count = 1
			}
			cp.Operations = mergeUniqueStrings(nil, e.Operations, maxOperationsPerEdge)
			buf.edges[e.ID] = cp
		}
	}
}

func (b *workspaceBuffer) toBatch() domain.IngestBatch {
	batch := domain.IngestBatch{
		Services:   make([]domain.Service, 0, len(b.services)),
		Containers: make([]domain.Container, 0, len(b.containers)),
		Resources:  make([]domain.Resource, 0, len(b.resources)),
		Edges:      make([]domain.Edge, 0, len(b.edges)),
	}
	for _, s := range b.services {
		batch.Services = append(batch.Services, s)
	}
	for _, c := range b.containers {
		batch.Containers = append(batch.Containers, c)
	}
	for _, r := range b.resources {
		batch.Resources = append(batch.Resources, r)
	}
	for _, e := range b.edges {
		batch.Edges = append(batch.Edges, e)
	}
	return batch
}

func mergeUniqueStrings(a, b []string, maxLen int) []string {
	if len(b) == 0 && (maxLen <= 0 || len(a) <= maxLen) {
		return a
	}
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]string, 0, len(a)+len(b))
	appendItem := func(s string) bool {
		if s == "" {
			return true
		}
		if _, ok := seen[s]; ok {
			return true
		}
		if maxLen > 0 && len(out) >= maxLen {
			return false
		}
		seen[s] = struct{}{}
		out = append(out, s)
		return true
	}
	for _, s := range a {
		if !appendItem(s) {
			return out
		}
	}
	for _, s := range b {
		if !appendItem(s) {
			return out
		}
	}
	return out
}
