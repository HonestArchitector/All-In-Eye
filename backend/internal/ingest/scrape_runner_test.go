package ingest

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

type stubScraper struct {
	name string
	kind string
	fn   func(ctx context.Context) (domain.IngestBatch, error)
}

func (s *stubScraper) Name() string { return s.name }
func (s *stubScraper) Kind() string { return s.kind }
func (s *stubScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	return s.fn(ctx)
}

type stubBatchApplier struct {
	mu      sync.Mutex
	batches []domain.IngestBatch
	fn      func(ctx context.Context, batch domain.IngestBatch) error
}

func (a *stubBatchApplier) ApplyBatch(ctx context.Context, batch domain.IngestBatch) error {
	a.mu.Lock()
	a.batches = append(a.batches, batch)
	fn := a.fn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, batch)
	}
	return nil
}

func TestScrapeManager_MultiScraperSuccess(t *testing.T) {
	applier := &stubBatchApplier{}
	s1 := &stubScraper{
		name: "pg:main",
		kind: "postgres",
		fn: func(context.Context) (domain.IngestBatch, error) {
			return domain.IngestBatch{
				Resources: []domain.Resource{{ID: "res:pg:orders"}, {ID: "res:pg:items"}},
				Services:  []domain.Service{{ID: "svc:orders"}},
			}, nil
		},
	}
	s2 := &stubScraper{
		name: "kafka:events",
		kind: "kafka",
		fn: func(context.Context) (domain.IngestBatch, error) {
			return domain.IngestBatch{
				Resources: []domain.Resource{{ID: "res:kafka:events"}},
				Services:  []domain.Service{{ID: "svc:billing"}, {ID: "svc:notify"}},
			}, nil
		},
	}

	mgr := NewScrapeManager(applier, s1, s2)
	statuses := mgr.RunAll(context.Background())
	if len(statuses) != 2 {
		t.Fatalf("expected 2 statuses, got %d", len(statuses))
	}
	if len(applier.batches) != 2 {
		t.Fatalf("expected ApplyBatch called twice, got %d", len(applier.batches))
	}
	if statuses[0].Name != "pg:main" || statuses[0].LastError != "" || statuses[0].LastSuccess.IsZero() {
		t.Fatalf("unexpected pg status: %+v", statuses[0])
	}
	if statuses[0].DiscoveredResources != 2 || statuses[0].DiscoveredServices != 1 {
		t.Fatalf("unexpected pg counts: %+v", statuses[0])
	}
	if statuses[1].Name != "kafka:events" || statuses[1].LastError != "" || statuses[1].LastSuccess.IsZero() {
		t.Fatalf("unexpected kafka status: %+v", statuses[1])
	}
	if statuses[1].DiscoveredResources != 1 || statuses[1].DiscoveredServices != 2 {
		t.Fatalf("unexpected kafka counts: %+v", statuses[1])
	}
}

func TestScrapeManager_ApplyBatchErrorAndTimeout(t *testing.T) {
	t.Run("records sanitized ApplyBatch error without updating success", func(t *testing.T) {
		var shouldFail atomic.Bool
		applier := &stubBatchApplier{
			fn: func(context.Context, domain.IngestBatch) error {
				if shouldFail.Load() {
					return errors.New("sync failed against postgres://atlas:TopSecret99@db.internal:5432/app")
				}
				return nil
			},
		}
		s := &stubScraper{
			name: "pg:primary",
			kind: "postgres",
			fn: func(context.Context) (domain.IngestBatch, error) {
				return domain.IngestBatch{Resources: []domain.Resource{{ID: "r1"}}}, nil
			},
		}
		mgr := NewScrapeManager(applier, s)

		okStatuses := mgr.RunAll(context.Background())
		firstSuccess := okStatuses[0].LastSuccess
		if firstSuccess.IsZero() || okStatuses[0].DiscoveredResources != 1 {
			t.Fatalf("expected initial success, got %+v", okStatuses[0])
		}

		shouldFail.Store(true)
		failStatuses := mgr.RunAll(context.Background())
		st := failStatuses[0]
		if !st.LastSuccess.Equal(firstSuccess) {
			t.Fatalf("expected LastSuccess preserved on ApplyBatch failure: got %v, want %v", st.LastSuccess, firstSuccess)
		}
		if st.LastError == "" {
			t.Fatal("expected LastError populated on ApplyBatch failure")
		}
		if strings.Contains(st.LastError, "TopSecret99") || strings.Contains(st.LastError, "atlas:") {
			t.Fatalf("ApplyBatch LastError leaked credentials: %q", st.LastError)
		}
		if !strings.Contains(st.LastError, "postgres://<redacted>@db.internal:5432/app") {
			t.Fatalf("expected redacted URL in LastError, got %q", st.LastError)
		}

		// Recovery clears LastError.
		shouldFail.Store(false)
		recovered := mgr.RunAll(context.Background())
		if recovered[0].LastError != "" {
			t.Fatalf("expected LastError cleared on recovery, got %q", recovered[0].LastError)
		}
	})

	t.Run("propagates context timeout into ApplyBatch", func(t *testing.T) {
		applier := &stubBatchApplier{
			fn: func(ctx context.Context, _ domain.IngestBatch) error {
				<-ctx.Done()
				return ctx.Err()
			},
		}
		s := &stubScraper{
			name: "redis:cache",
			kind: "redis",
			fn: func(context.Context) (domain.IngestBatch, error) {
				return domain.IngestBatch{Resources: []domain.Resource{{ID: "k1"}}}, nil
			},
		}
		mgr := NewScrapeManager(applier, s)

		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()

		statuses := mgr.RunAll(ctx)
		if !strings.Contains(statuses[0].LastError, context.DeadlineExceeded.Error()) {
			t.Fatalf("expected deadline exceeded error, got %q", statuses[0].LastError)
		}
		if !statuses[0].LastSuccess.IsZero() {
			t.Fatalf("expected zero LastSuccess after timeout, got %v", statuses[0].LastSuccess)
		}
	})
}

func TestScrapeManager_OverlapGuardSkipsConcurrentRuns(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var runs atomic.Int32

	s := &stubScraper{
		name: "slow",
		kind: "test",
		fn: func(ctx context.Context) (domain.IngestBatch, error) {
			runs.Add(1)
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return domain.IngestBatch{}, ctx.Err()
			}
			return domain.IngestBatch{Services: []domain.Service{{ID: "svc:1"}}}, nil
		},
	}
	mgr := NewScrapeManager(&stubBatchApplier{}, s)

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		mgr.RunAll(context.Background())
	}()

	<-started
	skipped := mgr.RunAll(context.Background())
	if len(skipped) != 1 || !skipped[0].LastRun.IsZero() {
		t.Fatalf("expected concurrent RunAll to return snapshot without running, got %+v", skipped)
	}
	close(release)
	wg.Wait()

	if got := runs.Load(); got != 1 {
		t.Fatalf("expected exactly 1 scrape execution, got %d", got)
	}
}

func TestScrapeManager_CredentialRedactionAcrossSchemes(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "http userinfo",
			raw:  "GET http://admin:hunter2@rmq.internal:15672/api/queues failed",
			want: "GET http://<redacted>@rmq.internal:15672/api/queues failed",
		},
		{
			name: "https userinfo",
			raw:  "POST https://bot:secret-tok@hooks.example.com/notify failed",
			want: "POST https://<redacted>@hooks.example.com/notify failed",
		},
		{
			name: "postgres dsn",
			raw:  "dial postgres://reader:pgpass@pg.internal:5432/prod refused",
			want: "dial postgres://<redacted>@pg.internal:5432/prod refused",
		},
		{
			name: "redis dsn",
			raw:  "redis://default:redisSecret@redis.internal:6379/0 timeout",
			want: "redis://<redacted>@redis.internal:6379/0 timeout",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := &stubScraper{
				name: tc.name,
				kind: "test",
				fn: func(context.Context) (domain.IngestBatch, error) {
					return domain.IngestBatch{}, errors.New(tc.raw)
				},
			}
			mgr := NewScrapeManager(nil, s)
			statuses := mgr.RunAll(context.Background())
			if statuses[0].LastError != tc.want {
				t.Fatalf("LastError = %q, want %q", statuses[0].LastError, tc.want)
			}
		})
	}
}

func TestScrapeManager_NilAndEmpty(t *testing.T) {
	var nilMgr *ScrapeManager
	if got := nilMgr.RunAll(context.Background()); len(got) != 0 {
		t.Fatalf("expected empty statuses from nil manager RunAll, got %+v", got)
	}
	if got := nilMgr.Status(); len(got) != 0 {
		t.Fatalf("expected empty statuses from nil manager Status, got %+v", got)
	}
	emptyMgr := NewScrapeManager(nil)
	if got := emptyMgr.RunAll(context.Background()); len(got) != 0 {
		t.Fatalf("expected empty statuses from empty manager RunAll, got %+v", got)
	}
}
