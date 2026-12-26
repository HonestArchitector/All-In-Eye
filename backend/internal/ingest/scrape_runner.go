package ingest

import (
	"context"
	"regexp"
	"sync"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

var scrapeURLUserinfoRe = regexp.MustCompile(`(?i)([a-z][a-z0-9+.-]*://)[^/\s@]+@`)

func sanitizeScrapeText(s string) string {
	return scrapeURLUserinfoRe.ReplaceAllString(s, "${1}<redacted>@")
}

// Scraper discovers infrastructure containers, resources, and services via read-only pull inspection.
type Scraper interface {
	Name() string
	Kind() string
	Scrape(ctx context.Context) (domain.IngestBatch, error)
}

// ScrapeTargetStatus reports the latest execution state of a configured pull scraper.
type ScrapeTargetStatus struct {
	Name                string    `json:"name"`
	Kind                string    `json:"kind"`
	LastRun             time.Time `json:"lastRun,omitempty"`
	LastSuccess         time.Time `json:"lastSuccess,omitempty"`
	LastError           string    `json:"lastError,omitempty"`
	DiscoveredResources int       `json:"discoveredResources"`
	DiscoveredServices  int       `json:"discoveredServices"`
}

// BatchApplier abstracts persistence so ScrapeManager stays decoupled from SQLite.
type BatchApplier interface {
	ApplyBatch(ctx context.Context, batch domain.IngestBatch) error
}

// ScrapeManager coordinates periodic and on-demand execution of pull scrapers.
type ScrapeManager struct {
	scrapers []Scraper
	applier  BatchApplier

	runMu    sync.Mutex
	mu       sync.RWMutex
	statuses []ScrapeTargetStatus
}

func NewScrapeManager(applier BatchApplier, scrapers ...Scraper) *ScrapeManager {
	statuses := make([]ScrapeTargetStatus, len(scrapers))
	for i, s := range scrapers {
		statuses[i] = ScrapeTargetStatus{
			Name: s.Name(),
			Kind: s.Kind(),
		}
	}
	return &ScrapeManager{
		scrapers: scrapers,
		applier:  applier,
		statuses: statuses,
	}
}

func (m *ScrapeManager) Status() []ScrapeTargetStatus {
	if m == nil {
		return []ScrapeTargetStatus{}
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]ScrapeTargetStatus, len(m.statuses))
	copy(out, m.statuses)
	return out
}

// RunAll executes every configured scraper sequentially and persists discovered batches.
// Concurrent invocations skip cleanly instead of overlapping.
func (m *ScrapeManager) RunAll(ctx context.Context) []ScrapeTargetStatus {
	if m == nil || len(m.scrapers) == 0 {
		return []ScrapeTargetStatus{}
	}
	if !m.runMu.TryLock() {
		return m.Status()
	}
	defer m.runMu.Unlock()

	for i, s := range m.scrapers {
		m.runOne(ctx, i, s)
	}
	return m.Status()
}

func (m *ScrapeManager) runOne(ctx context.Context, idx int, s Scraper) {
	now := time.Now().UTC()
	scrapeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	batch, err := s.Scrape(scrapeCtx)
	var applyErr error
	if err == nil && m.applier != nil {
		applyErr = m.applier.ApplyBatch(scrapeCtx, batch)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	st := &m.statuses[idx]
	st.LastRun = now
	if err != nil {
		st.LastError = sanitizeScrapeText(err.Error())
		return
	}
	if applyErr != nil {
		st.LastError = sanitizeScrapeText(applyErr.Error())
		return
	}
	st.LastError = ""
	st.LastSuccess = now
	st.DiscoveredResources = len(batch.Resources)
	st.DiscoveredServices = len(batch.Services)
}
