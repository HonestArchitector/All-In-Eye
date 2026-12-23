package api

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func (s *Server) handleGetTopology(w http.ResponseWriter, r *http.Request) {
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	domainFilter := strings.TrimSpace(r.URL.Query().Get("domain"))
	windowParam := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("window")))
	hideStale := strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("hideStale")), "true")

	if domainFilter != "" || (windowParam != "" && windowParam != "all" && hideStale) {
		topo = filterTopology(topo, domainFilter, parseWindowDuration(windowParam), hideStale, time.Now().UTC())
	}

	raw, err := json.Marshal(topo)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	sum := sha256.Sum256(raw)
	etag := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Add("Vary", "Accept-Encoding")

	if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm != "" && inm == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if strings.Contains(strings.ToLower(r.Header.Get("Accept-Encoding")), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.WriteHeader(http.StatusOK)
		gz := gzip.NewWriter(w)
		_, _ = gz.Write(raw)
		_ = gz.Close()
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func parseWindowDuration(window string) time.Duration {
	switch window {
	case "15m":
		return 15 * time.Minute
	case "1h":
		return time.Hour
	case "24h":
		return 24 * time.Hour
	case "7d":
		return 7 * 24 * time.Hour
	default:
		return 0
	}
}

func filterTopology(topo domain.Topology, domainFilter string, window time.Duration, hideStale bool, now time.Time) domain.Topology {
	keptServices := make([]domain.Service, 0, len(topo.Services))
	svcSet := make(map[string]bool, len(topo.Services))

	for _, svc := range topo.Services {
		if domainFilter != "" && !strings.EqualFold(svc.Domain, domainFilter) {
			continue
		}
		if hideStale && window > 0 && !svc.LastSeen.IsZero() && now.Sub(svc.LastSeen) > window {
			continue
		}
		keptServices = append(keptServices, svc)
		svcSet[svc.ID] = true
	}

	// Keep edges touching at least one kept service and collect referenced resources.
	keptEdges := make([]domain.Edge, 0, len(topo.Edges))
	resSet := make(map[string]bool)
	for _, e := range topo.Edges {
		fromIsSvc := strings.HasPrefix(e.From, "svc:")
		toIsSvc := strings.HasPrefix(e.To, "svc:")
		if fromIsSvc && toIsSvc {
			if !svcSet[e.From] || !svcSet[e.To] {
				continue
			}
		} else if fromIsSvc && !svcSet[e.From] {
			continue
		} else if toIsSvc && !svcSet[e.To] {
			continue
		}
		keptEdges = append(keptEdges, e)
		if !fromIsSvc {
			resSet[e.From] = true
		}
		if !toIsSvc {
			resSet[e.To] = true
		}
	}

	keptContainers := make([]domain.Container, 0, len(topo.Containers))
	for _, c := range topo.Containers {
		var keptRes []domain.Resource
		for _, r := range c.Resources {
			if resSet[r.ID] {
				keptRes = append(keptRes, r)
			}
		}
		if len(keptRes) > 0 {
			cp := c
			cp.Resources = keptRes
			keptContainers = append(keptContainers, cp)
		}
	}

	return domain.Topology{
		SchemaVersion: topo.SchemaVersion,
		Services:      keptServices,
		Containers:    keptContainers,
		Edges:         keptEdges,
	}
}
