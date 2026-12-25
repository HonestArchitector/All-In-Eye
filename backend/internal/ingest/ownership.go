package ingest

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"gopkg.in/yaml.v3"
)

const (
	// MaxOwnershipBytes caps CODEOWNERS and Backstage catalog payloads at 2 MiB.
	MaxOwnershipBytes  = 2 << 20
	maxCodeownersLines = 10000
	maxOwnerRunes      = 128
)

var ownerLabelPriority = []string{
	"aine.dev/owner",
	"owner",
	"team",
	"com.aine.owner",
	"org.opencontainers.image.authors",
	"app.kubernetes.io/part-of",
}

// SanitizeOwner cleans an owner/team string by replacing whitespace control
// characters with spaces, removing remaining control characters, trimming
// surrounding whitespace, and capping length at 128 runes.
func SanitizeOwner(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch {
		case r == '\r' || r == '\n' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
		}
	}
	cleaned := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(cleaned) > maxOwnerRunes {
		runes := []rune(cleaned)
		cleaned = strings.TrimSpace(string(runes[:maxOwnerRunes]))
	}
	return cleaned
}

// extractLabels normalizes Docker Compose labels from either a YAML map or a
// slice of "key=value" strings.
func extractLabels(raw any) map[string]string {
	labels := make(map[string]string)
	switch v := raw.(type) {
	case map[string]any:
		for k, val := range v {
			key := strings.TrimSpace(k)
			if key == "" || val == nil {
				continue
			}
			labels[key] = strings.TrimSpace(fmt.Sprint(val))
		}
	case map[string]string:
		for k, val := range v {
			key := strings.TrimSpace(k)
			if key == "" {
				continue
			}
			labels[key] = strings.TrimSpace(val)
		}
	case []any:
		for _, item := range v {
			s, ok := item.(string)
			if !ok {
				continue
			}
			if idx := strings.IndexByte(s, '='); idx > 0 {
				key := strings.TrimSpace(s[:idx])
				val := strings.TrimSpace(s[idx+1:])
				if key != "" {
					labels[key] = val
				}
			}
		}
	case []string:
		for _, s := range v {
			if idx := strings.IndexByte(s, '='); idx > 0 {
				key := strings.TrimSpace(s[:idx])
				val := strings.TrimSpace(s[idx+1:])
				if key != "" {
					labels[key] = val
				}
			}
		}
	}
	return labels
}

// extractOwnerFromLabels resolves a service owner from container/service labels
// using the unified AINE ownership precedence order.
func extractOwnerFromLabels(labels map[string]string) string {
	if len(labels) == 0 {
		return ""
	}
	for _, key := range ownerLabelPriority {
		if val := SanitizeOwner(labels[key]); val != "" {
			return val
		}
	}
	return ""
}

// extractCatalogFromLabels builds optional ServiceCatalog metadata from
// standard aine.dev/* and backstage.io/* labels/annotations, sanitizing URLs.
func extractCatalogFromLabels(labels map[string]string) *domain.ServiceCatalog {
	if len(labels) == 0 {
		return nil
	}
	repoRaw := firstNonEmpty(labels["aine.dev/repo"], labels["backstage.io/source-location"])
	cat := domain.ServiceCatalog{
		Description:  strings.TrimSpace(labels["aine.dev/description"]),
		Tier:         strings.TrimSpace(labels["aine.dev/tier"]),
		RepoURL:      sanitizeExternalURL(stripBackstageURLPrefix(repoRaw)),
		RunbookURL:   sanitizeExternalURL(labels["aine.dev/runbook"]),
		DashboardURL: sanitizeExternalURL(labels["aine.dev/dashboard"]),
		OnCall:       strings.TrimSpace(labels["aine.dev/oncall"]),
	}
	if cat == (domain.ServiceCatalog{}) {
		return nil
	}
	return &cat
}

func stripBackstageURLPrefix(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(trimmed), "url:") {
		return strings.TrimSpace(trimmed[4:])
	}
	return trimmed
}

type codeownersRule struct {
	pattern string
	owners  string
}

var genericPathSegments = map[string]struct{}{
	"src": {}, "services": {}, "service": {}, "apps": {}, "app": {},
	"packages": {}, "pkg": {}, "cmd": {}, "internal": {}, "lib": {},
	"api": {}, "backend": {}, "frontend": {}, "web": {}, "server": {},
	"client": {}, "v1": {}, "v2": {}, "v3": {}, "infra": {}, "deploy": {},
	"k8s": {}, "helm": {}, "config": {}, "docs": {},
}

// ParseCodeowners parses GitHub/GitLab CODEOWNERS content and maps matching
// rules to existing workspace services (last matching rule wins).
// It enforces a 2 MiB size limit and a 10,000 line limit.
// Locked services are counted in matched and skippedLocked and excluded from batch.Services.
func ParseCodeowners(data []byte, existing []domain.Service) (domain.IngestBatch, int, int, error) {
	if len(data) > MaxOwnershipBytes {
		return domain.IngestBatch{}, 0, 0, fmt.Errorf("CODEOWNERS payload exceeds maximum size of %d bytes", MaxOwnershipBytes)
	}

	normalized := strings.ReplaceAll(string(data), "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	normalized = strings.TrimSuffix(normalized, "\n")
	var lines []string
	if normalized != "" {
		lines = strings.Split(normalized, "\n")
	}
	if len(lines) > maxCodeownersLines {
		return domain.IngestBatch{}, 0, 0, fmt.Errorf("CODEOWNERS payload exceeds maximum line count of %d", maxCodeownersLines)
	}

	var rules []codeownersRule
	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = stripInlineComment(line)
		if line == "" {
			continue
		}
		// Ignore GitLab CODEOWNERS section headers like [Team] or ^[Optional Team].
		if strings.HasPrefix(line, "[") || strings.HasPrefix(line, "^[") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		owner := SanitizeOwner(strings.Join(fields[1:], ", "))
		if owner == "" {
			continue
		}
		rules = append(rules, codeownersRule{
			pattern: strings.ToLower(fields[0]),
			owners:  owner,
		})
	}

	if len(rules) == 0 || len(existing) == 0 {
		return domain.IngestBatch{}, 0, 0, nil
	}

	matched := 0
	skippedLocked := 0
	var updated []domain.Service
	for _, svc := range existing {
		candidates := serviceMatchCandidates(svc)
		if len(candidates) == 0 {
			continue
		}
		winningOwner := ""
		for _, rule := range rules {
			if codeownersPatternMatches(rule.pattern, candidates) {
				winningOwner = rule.owners
			}
		}
		if winningOwner == "" {
			continue
		}
		matched++
		if svc.OwnerLocked {
			skippedLocked++
			continue
		}
		updated = append(updated, domain.Service{
			ID:       svc.ID,
			Name:     svc.Name,
			Owner:    winningOwner,
			Source:   svc.Source,
			LastSeen: svc.LastSeen,
		})
	}

	return domain.IngestBatch{Services: updated}, matched, skippedLocked, nil
}

// stripInlineComment removes unescaped inline '#' comments while preserving '\#'.
func stripInlineComment(line string) string {
	var b strings.Builder
	b.Grow(len(line))
	escaped := false
	for i := 0; i < len(line); i++ {
		ch := line[i]
		if escaped {
			if ch != '#' {
				b.WriteByte('\\')
			}
			b.WriteByte(ch)
			escaped = false
			continue
		}
		if ch == '\\' {
			escaped = true
			continue
		}
		if ch == '#' {
			break
		}
		b.WriteByte(ch)
	}
	if escaped {
		b.WriteByte('\\')
	}
	return strings.TrimSpace(b.String())
}

func serviceMatchCandidates(svc domain.Service) []string {
	seen := make(map[string]struct{}, 3)
	add := func(v string) {
		s := strings.ToLower(strings.TrimSpace(v))
		if s != "" {
			seen[s] = struct{}{}
		}
	}
	add(svc.Name)
	add(strings.ReplaceAll(strings.TrimSpace(svc.Name), " ", "-"))
	add(strings.TrimPrefix(strings.ToLower(svc.ID), "svc:"))

	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	return out
}

func isGenericSegment(seg string) bool {
	_, ok := genericPathSegments[seg]
	return ok
}

func codeownersPatternMatches(pattern string, candidates []string) bool {
	trimmed := strings.Trim(pattern, "/")
	if trimmed == "" {
		return false
	}
	if trimmed == "*" || trimmed == "**" {
		return true
	}

	rawSegments := strings.Split(trimmed, "/")
	meaningful := make([]string, 0, len(rawSegments))
	for _, seg := range rawSegments {
		if seg == "" || seg == "." || seg == "*" || seg == "**" {
			continue
		}
		meaningful = append(meaningful, seg)
	}
	if len(meaningful) == 0 {
		return false
	}

	specific := make([]string, 0, len(meaningful))
	for i, seg := range meaningful {
		isLast := i == len(meaningful)-1
		if isLast && strings.Contains(seg, ".") {
			if dotIdx := strings.LastIndexByte(seg, '.'); dotIdx > 0 {
				stem := seg[:dotIdx]
				if stem != "*" && stem != "**" && !isGenericSegment(stem) {
					specific = append(specific, stem)
				}
			}
			if !strings.HasPrefix(seg, "*.") && !isGenericSegment(seg) {
				specific = append(specific, seg)
			}
			continue
		}
		if !isGenericSegment(seg) {
			specific = append(specific, seg)
		}
	}

	// If the path contains only generic segments (e.g. "/api/"), fall back to the rightmost one.
	toMatch := specific
	if len(toMatch) == 0 {
		last := meaningful[len(meaningful)-1]
		if dotIdx := strings.LastIndexByte(last, '.'); dotIdx > 0 && !strings.HasPrefix(last, "*.") {
			toMatch = []string{last[:dotIdx], last}
		} else {
			toMatch = []string{last}
		}
	}

	for i := len(toMatch) - 1; i >= 0; i-- {
		seg := toMatch[i]
		for _, cand := range candidates {
			if matchSimpleGlob(seg, cand) {
				return true
			}
		}
	}
	return false
}

// matchSimpleGlob performs linear-time rune-aware wildcard matching supporting
// '*' and '?' without regular expressions or catastrophic backtracking.
func matchSimpleGlob(pattern, text string) bool {
	p := []rune(pattern)
	t := []rune(text)
	pi, ti := 0, 0
	starIdx := -1
	matchIdx := 0

	for ti < len(t) {
		if pi < len(p) && (p[pi] == '?' || p[pi] == t[ti]) {
			pi++
			ti++
		} else if pi < len(p) && p[pi] == '*' {
			starIdx = pi
			matchIdx = ti
			pi++
		} else if starIdx != -1 {
			pi = starIdx + 1
			matchIdx++
			ti = matchIdx
		} else {
			return false
		}
	}
	for pi < len(p) && p[pi] == '*' {
		pi++
	}
	return pi == len(p)
}

type backstageEntity struct {
	Kind     string            `yaml:"kind"`
	Metadata backstageMetadata `yaml:"metadata"`
	Spec     backstageSpec     `yaml:"spec"`
}

type backstageMetadata struct {
	Name        string            `yaml:"name"`
	Namespace   string            `yaml:"namespace"`
	Description string            `yaml:"description"`
	Annotations map[string]string `yaml:"annotations"`
	Links       []backstageLink   `yaml:"links"`
}

type backstageLink struct {
	URL   string `yaml:"url"`
	Title string `yaml:"title"`
	Type  string `yaml:"type"`
}

type backstageSpec struct {
	Owner     string `yaml:"owner"`
	System    string `yaml:"system"`
	Lifecycle string `yaml:"lifecycle"`
}

// ParseBackstageCatalog parses single- or multi-document Backstage catalog-info.yaml
// files, importing Component entities as services with normalized owners and sanitized URLs.
func ParseBackstageCatalog(data []byte) (domain.IngestBatch, int, error) {
	if err := validateYAMLPayload(data, true); err != nil {
		return domain.IngestBatch{}, 0, fmt.Errorf("parse backstage catalog yaml: %w", err)
	}

	now := time.Now().UTC()
	dec := yaml.NewDecoder(bytes.NewReader(data))
	var services []domain.Service

	for {
		var ent backstageEntity
		err := dec.Decode(&ent)
		if err == io.EOF {
			break
		}
		if err != nil {
			return domain.IngestBatch{}, 0, fmt.Errorf("parse backstage catalog yaml: %w", err)
		}
		if !strings.EqualFold(strings.TrimSpace(ent.Kind), "Component") {
			continue
		}
		name := strings.TrimSpace(ent.Metadata.Name)
		if name == "" {
			continue
		}

		owner := normalizeBackstageEntityRef(ent.Spec.Owner)
		if owner == "" {
			owner = extractOwnerFromLabels(ent.Metadata.Annotations)
		}
		domainName := firstNonEmpty(
			strings.TrimSpace(ent.Metadata.Annotations["aine.dev/domain"]),
			normalizeBackstageEntityRef(ent.Spec.System),
		)

		cat := domain.ServiceCatalog{
			Description:  firstNonEmpty(ent.Metadata.Annotations["aine.dev/description"], ent.Metadata.Description),
			Tier:         firstNonEmpty(ent.Metadata.Annotations["aine.dev/tier"], ent.Spec.Lifecycle),
			RepoURL:      sanitizeExternalURL(stripBackstageURLPrefix(firstNonEmpty(ent.Metadata.Annotations["aine.dev/repo"], ent.Metadata.Annotations["backstage.io/source-location"]))),
			RunbookURL:   sanitizeExternalURL(ent.Metadata.Annotations["aine.dev/runbook"]),
			DashboardURL: sanitizeExternalURL(ent.Metadata.Annotations["aine.dev/dashboard"]),
			OnCall:       strings.TrimSpace(ent.Metadata.Annotations["aine.dev/oncall"]),
		}
		for _, link := range ent.Metadata.Links {
			safeURL := sanitizeExternalURL(link.URL)
			if safeURL == "" {
				continue
			}
			hint := strings.ToLower(link.Type + " " + link.Title)
			switch {
			case cat.RunbookURL == "" && strings.Contains(hint, "runbook"):
				cat.RunbookURL = safeURL
			case cat.DashboardURL == "" && strings.Contains(hint, "dashboard"):
				cat.DashboardURL = safeURL
			case cat.RepoURL == "" && (strings.Contains(hint, "repo") || strings.Contains(hint, "source")):
				cat.RepoURL = safeURL
			}
		}

		var catalog *domain.ServiceCatalog
		if cat != (domain.ServiceCatalog{}) {
			catalog = &cat
		}

		services = append(services, domain.Service{
			ID:       SlugifyID("svc", name),
			Name:     name,
			Owner:    owner,
			Domain:   domainName,
			Catalog:  catalog,
			Source:   domain.SourceManual,
			LastSeen: now,
		})
	}

	return domain.IngestBatch{Services: services}, len(services), nil
}

// normalizeBackstageEntityRef simplifies Backstage entity references such as
// "group:default/payments-team" -> "payments-team", "user:default/alice" -> "alice",
// and "group:fin/payments" -> "fin/payments".
func normalizeBackstageEntityRef(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	lower := strings.ToLower(s)
	for _, prefix := range []string{"group:", "user:", "system:"} {
		if strings.HasPrefix(lower, prefix) {
			s = strings.TrimSpace(s[len(prefix):])
			break
		}
	}
	if idx := strings.IndexByte(s, '/'); idx >= 0 {
		ns := strings.TrimSpace(s[:idx])
		name := strings.TrimSpace(s[idx+1:])
		if ns == "" || strings.EqualFold(ns, "default") {
			return SanitizeOwner(name)
		}
		if name == "" {
			return SanitizeOwner(ns)
		}
		return SanitizeOwner(ns + "/" + name)
	}
	return SanitizeOwner(s)
}
