package api

import (
	"fmt"
	"html"
	"net/http"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

// handleEmbedSVG renders a lightweight, self-contained live SVG snapshot of the topology
// suitable for embedding directly in Confluence, Notion, Backstage, or Markdown docs.
func (s *Server) handleEmbedSVG(w http.ResponseWriter, r *http.Request) {
	var topo domain.Topology
	var title string

	shareToken := strings.TrimSpace(r.URL.Query().Get("share"))
	if shareToken != "" {
		view, err := s.repo.GetSharedDraft(r.Context(), shareToken)
		if err != nil {
			writeError(w, http.StatusNotFound, "shared plan not found")
			return
		}
		topo = view.Topology
		title = view.Draft.Name
	} else {
		p, err := s.auth.Authenticate(r)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		wsID := extractWorkspaceID(r)
		if !p.AllowsWorkspace(wsID) {
			writeError(w, http.StatusForbidden, "access denied for workspace")
			return
		}
		ctx := store.WithWorkspace(r.Context(), wsID)
		t, err := s.repo.GetTopology(ctx)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		topo = t
		title = "All In Eye — Live Architecture"
	}

	if dom := strings.TrimSpace(r.URL.Query().Get("domain")); dom != "" {
		topo = filterTopology(topo, dom, 0, false, time.Time{})
	}

	dark := !strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("theme")), "light")
	svg := renderCompactEmbedSVG(topo, title, dark)

	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(svg))
}

func renderCompactEmbedSVG(topo domain.Topology, title string, dark bool) string {
	bg := "#0b1120"
	cardBg := "#151f32"
	cardStroke := "#2b3b57"
	textColor := "#f1f5f9"
	mutedColor := "#94a3b8"
	accent := "#38bdf8"
	if !dark {
		bg = "#f8fafc"
		cardBg = "#ffffff"
		cardStroke = "#cbd5e1"
		textColor = "#0f172a"
		mutedColor = "#64748b"
		accent = "#2563eb"
	}

	const (
		maxEmbedSVGWidth = 4096
		embedPadX        = 40
		embedColWidth    = 220
		embedSvcRowH     = 84
		embedContRowH    = 92
		embedHeaderH     = 80
		embedSectionGap  = 66
		embedPadBottom   = 24
	)
	maxCols := (maxEmbedSVGWidth - 2*embedPadX) / embedColWidth

	svcCount := len(topo.Services)
	contCount := len(topo.Containers)
	cols := svcCount
	if contCount > cols {
		cols = contCount
	}
	if cols < 2 {
		cols = 2
	}
	if cols > maxCols {
		cols = maxCols
	}

	svcRows := 0
	if svcCount > 0 {
		svcRows = (svcCount + maxCols - 1) / maxCols
	}
	contRows := 0
	if contCount > 0 {
		contRows = (contCount + maxCols - 1) / maxCols
	}

	width := 2*embedPadX + cols*embedColWidth
	if width > maxEmbedSVGWidth {
		width = maxEmbedSVGWidth
	}

	contStartY := embedHeaderH
	if svcRows > 0 {
		contStartY = embedHeaderH + svcRows*embedSvcRowH + embedSectionGap
	}
	height := 320
	if contRows > 0 {
		needed := contStartY + contRows*embedContRowH + embedPadBottom
		if needed > height {
			height = needed
		}
		if height < 380 {
			height = 380
		}
	} else if svcRows > 0 {
		needed := embedHeaderH + svcRows*embedSvcRowH + embedPadBottom
		if needed > height {
			height = needed
		}
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">`, width, height, width, height))
	b.WriteString(fmt.Sprintf(`<rect width="100%%" height="100%%" fill="%s" rx="12"/>`, bg))
	b.WriteString(fmt.Sprintf(`<text x="24" y="34" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700" fill="%s">%s</text>`, textColor, html.EscapeString(title)))
	b.WriteString(fmt.Sprintf(`<text x="24" y="52" font-family="system-ui, -apple-system, sans-serif" font-size="11" fill="%s">%d services · %d containers · %d edges</text>`, mutedColor, svcCount, contCount, len(topo.Edges)))

	nodePos := make(map[string][2]int)

	for i, svc := range topo.Services {
		col := i % maxCols
		row := i / maxCols
		x := embedPadX + col*embedColWidth
		y := embedHeaderH + row*embedSvcRowH
		nodePos[svc.ID] = [2]int{x + 95, y + 32}
		b.WriteString(fmt.Sprintf(`<rect x="%d" y="%d" width="190" height="64" rx="10" fill="%s" stroke="%s" stroke-width="1.5"/>`, x, y, cardBg, cardStroke))
		b.WriteString(fmt.Sprintf(`<rect x="%d" y="%d" width="166" height="3" rx="1.5" fill="%s"/>`, x+12, y, accent))
		b.WriteString(fmt.Sprintf(`<text x="%d" y="%d" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="%s">%s</text>`, x+14, y+28, textColor, html.EscapeString(svc.Name)))
		sub := svc.Domain
		if sub == "" {
			sub = svc.Language
		}
		if sub == "" {
			sub = string(svc.Source)
		}
		b.WriteString(fmt.Sprintf(`<text x="%d" y="%d" font-family="ui-monospace, monospace" font-size="10.5" fill="%s">%s</text>`, x+14, y+48, mutedColor, html.EscapeString(sub)))
	}

	for i, c := range topo.Containers {
		col := i % maxCols
		row := i / maxCols
		x := embedPadX + col*embedColWidth
		y := contStartY + row*embedContRowH
		nodePos[c.ID] = [2]int{x + 95, y + 36}
		for _, r := range c.Resources {
			nodePos[r.ID] = [2]int{x + 95, y + 36}
		}
		b.WriteString(fmt.Sprintf(`<rect x="%d" y="%d" width="190" height="72" rx="10" fill="%s" stroke="%s" stroke-width="1.5" stroke-dasharray="4 2"/>`, x, y, cardBg, cardStroke))
		b.WriteString(fmt.Sprintf(`<text x="%d" y="%d" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="%s">%s</text>`, x+14, y+28, textColor, html.EscapeString(c.Name)))
		b.WriteString(fmt.Sprintf(`<text x="%d" y="%d" font-family="ui-monospace, monospace" font-size="10.5" fill="%s">%d resource(s)</text>`, x+14, y+48, mutedColor, len(c.Resources)))
	}

	for _, e := range topo.Edges {
		p1, ok1 := nodePos[e.From]
		p2, ok2 := nodePos[e.To]
		if !ok1 || !ok2 {
			continue
		}
		b.WriteString(fmt.Sprintf(`<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="%s" stroke-width="1.5" opacity="0.65"/>`, p1[0], p1[1], p2[0], p2[1], accent))
	}

	b.WriteString(`</svg>`)
	return b.String()
}
