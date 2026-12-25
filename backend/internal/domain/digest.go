package domain

import (
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// AutoDigestSnapshotPrefix identifies baseline snapshots created automatically by the drift digest scheduler.
const AutoDigestSnapshotPrefix = "snap-auto-digest-"

const (
	maxDigestEntityRunes   = 80
	maxDigestNewBullets    = 5
	maxDigestResolvedTexts = 3
)

var (
	reURLCredentials = regexp.MustCompile(`(?i)(https?|postgres|postgresql|mysql|mongodb|redis|amqp|amqps|kafka)://[^/\s@]+:[^/\s@]*@`)
	reQuerySecret    = regexp.MustCompile(`(?i)([?&](?:key|api[_-]?key|token|access[_-]?token|secret|password|sig|signature)=)[^&\s"'<>]+`)
	reBearerToken    = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*`)
)

// HeuristicDeltaSummary summarizes counts of newly observed and no longer observed heuristic findings.
type HeuristicDeltaSummary struct {
	AddedCount     int                   `json:"addedCount"`
	ResolvedCount  int                   `json:"resolvedCount"`
	AddedByKind    map[HeuristicKind]int `json:"addedByKind"`
	ResolvedByKind map[HeuristicKind]int `json:"resolvedByKind"`
}

// ArchitectureDigest describes neutral topology and heuristic changes between two refs in a single workspace.
type ArchitectureDigest struct {
	WorkspaceID      string                `json:"workspaceId"`
	WorkspaceName    string                `json:"workspaceName"`
	GeneratedAt      time.Time             `json:"generatedAt"`
	HasBaseline      bool                  `json:"hasBaseline"`
	From             TopologyDiffRef       `json:"from"`
	To               TopologyDiffRef       `json:"to"`
	HasChanges       bool                  `json:"hasChanges"`
	Structural       TopologyDiffSummary   `json:"structural"`
	Heuristics       HeuristicDeltaSummary `json:"heuristics"`
	NewFindings      []HeuristicFinding    `json:"newFindings"`
	ResolvedFindings []HeuristicFinding    `json:"resolvedFindings"`
	Title            string                `json:"title"`
	Summary          string                `json:"summary"`
	DiffPath         string                `json:"diffPath,omitempty"`
	DiffURL          string                `json:"diffUrl,omitempty"`
	WebhookCount     int                   `json:"webhookCount"`
}

// ChangeFeedEntry represents a single factual transition entry in the workspace change feed.
type ChangeFeedEntry struct {
	ID          string                `json:"id"`
	Kind        string                `json:"kind"` // "live_drift" | "weekly_digest" | "release_snapshot"
	From        TopologyDiffRef       `json:"from"`
	To          TopologyDiffRef       `json:"to"`
	Timestamp   time.Time             `json:"timestamp"`
	HasChanges  bool                  `json:"hasChanges"`
	Structural  TopologyDiffSummary   `json:"structural"`
	Heuristics  HeuristicDeltaSummary `json:"heuristics"`
	SummaryText string                `json:"summaryText"`
	DiffPath    string                `json:"diffPath"`
}

// DriftDigestRun records a single scheduled or manual digest execution for idempotency and auditability.
type DriftDigestRun struct {
	ID             string    `json:"id"`
	WorkspaceID    string    `json:"workspaceId"`
	TriggerType    string    `json:"triggerType"` // "scheduled" | "manual"
	ScheduleWindow *string   `json:"scheduleWindow,omitempty"`
	FromSnapshotID string    `json:"fromSnapshotId"`
	ToSnapshotID   string    `json:"toSnapshotId"`
	HasChanges     bool      `json:"hasChanges"`
	SummaryText    string    `json:"summaryText"`
	Status         string    `json:"status"` // "running" | "sent" | "skipped_empty" | "bootstrapped" | "failed"
	ErrorSummary   string    `json:"errorSummary,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
}

// ValidatePublicBaseURL validates and normalizes an optional external base URL used for digest deep links.
// An empty string is allowed and returns "", nil.
func ValidatePublicBaseURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		if ch < 0x20 || ch == 0x7f || ch == '\\' || ch == ' ' || ch == '\t' {
			return "", fmt.Errorf("publicBaseUrl contains invalid character")
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid publicBaseUrl: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("publicBaseUrl scheme must be http or https")
	}
	if u.Opaque != "" {
		return "", fmt.Errorf("publicBaseUrl must not be opaque")
	}
	if u.User != nil {
		return "", fmt.Errorf("publicBaseUrl must not include userinfo")
	}
	if u.Hostname() == "" {
		return "", fmt.Errorf("publicBaseUrl must include a hostname")
	}
	if u.ForceQuery || strings.ContainsAny(trimmed, "?#") {
		return "", fmt.Errorf("publicBaseUrl must not include query parameters or fragments")
	}
	if strings.Contains(u.Path, "//") {
		return "", fmt.Errorf("publicBaseUrl path must not contain //")
	}
	for _, seg := range strings.Split(u.Path, "/") {
		if seg == ".." {
			return "", fmt.Errorf("publicBaseUrl path must not contain '..'")
		}
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	return u.String(), nil
}

// BuildDiffDeepLink constructs a relative query deep link and optional absolute URL using a validated publicBaseURL.
// It never derives base URLs from untrusted HTTP Host headers.
func BuildDiffDeepLink(publicBaseURL, workspaceID, fromID, toID string) (diffPath string, diffURL string) {
	q := url.Values{}
	if ws := strings.TrimSpace(workspaceID); ws != "" {
		q.Set("workspace", ws)
	}
	if from := strings.TrimSpace(fromID); from != "" {
		q.Set("diffFrom", from)
	}
	if to := strings.TrimSpace(toID); to != "" && to != "live" {
		q.Set("diffTo", to)
	}
	diffPath = "?" + q.Encode()

	if base, err := ValidatePublicBaseURL(publicBaseURL); err == nil && base != "" {
		diffURL = base + "/" + diffPath
	}
	return diffPath, diffURL
}

// BuildArchitectureDigest computes a neutral, scrubbed architecture drift digest between base and target topologies.
func BuildArchitectureDigest(
	workspaceID, workspaceName, publicBaseURL string,
	generatedAt time.Time,
	fromRef, toRef TopologyDiffRef,
	base, target Topology,
) ArchitectureDigest {
	if generatedAt.IsZero() {
		generatedAt = time.Now().UTC()
	}
	if strings.TrimSpace(workspaceName) == "" {
		workspaceName = workspaceID
	}

	diff := DiffTopologies(fromRef, toRef, base, target)
	heuristics, newFindings, resolvedFindings := diffHeuristics(base, target)
	newFindings = scrubFindings(newFindings)
	resolvedFindings = scrubFindings(resolvedFindings)
	hasChanges := hasStructuralChanges(diff.Summary) || heuristics.AddedCount > 0 || heuristics.ResolvedCount > 0

	fromLabel := safeDigestLabel(fromRef.Label, fromRef.ID)
	toLabel := safeDigestLabel(toRef.Label, toRef.ID)
	safeWorkspaceName := safeDigestLabel(workspaceName, workspaceID)
	title := fmt.Sprintf("Architecture Digest — %s", safeWorkspaceName)
	summary := formatDigestSummary(fromLabel, toLabel, hasChanges, diff.Summary, heuristics, newFindings, resolvedFindings)
	diffPath, diffURL := BuildDiffDeepLink(publicBaseURL, workspaceID, fromRef.ID, toRef.ID)

	return ArchitectureDigest{
		WorkspaceID:      workspaceID,
		WorkspaceName:    safeWorkspaceName,
		GeneratedAt:      generatedAt.UTC(),
		HasBaseline:      true,
		From:             fromRef,
		To:               toRef,
		HasChanges:       hasChanges,
		Structural:       diff.Summary,
		Heuristics:       heuristics,
		NewFindings:      newFindings,
		ResolvedFindings: resolvedFindings,
		Title:            title,
		Summary:          summary,
		DiffPath:         diffPath,
		DiffURL:          diffURL,
	}
}

// BuildChangeFeedEntry computes a compact factual change feed entry between two topology refs.
func BuildChangeFeedEntry(
	id, kind, workspaceID string,
	ts time.Time,
	fromRef, toRef TopologyDiffRef,
	base, target Topology,
) ChangeFeedEntry {
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	diff := DiffTopologies(fromRef, toRef, base, target)
	heuristics, _, _ := diffHeuristics(base, target)
	hasChanges := hasStructuralChanges(diff.Summary) || heuristics.AddedCount > 0 || heuristics.ResolvedCount > 0

	fromLabel := safeDigestLabel(fromRef.Label, fromRef.ID)
	toLabel := safeDigestLabel(toRef.Label, toRef.ID)
	summaryText := formatCompactDeltaText(fromLabel, toLabel, hasChanges, diff.Summary, heuristics)
	diffPath, _ := BuildDiffDeepLink("", workspaceID, fromRef.ID, toRef.ID)

	return ChangeFeedEntry{
		ID:          id,
		Kind:        kind,
		From:        fromRef,
		To:          toRef,
		Timestamp:   ts.UTC(),
		HasChanges:  hasChanges,
		Structural:  diff.Summary,
		Heuristics:  heuristics,
		SummaryText: summaryText,
		DiffPath:    diffPath,
	}
}

func diffHeuristics(base, target Topology) (HeuristicDeltaSummary, []HeuristicFinding, []HeuristicFinding) {
	baseFindings := AnalyzeHeuristics(base)
	targetFindings := AnalyzeHeuristics(target)

	baseByID := make(map[string]HeuristicFinding, len(baseFindings))
	for _, f := range baseFindings {
		baseByID[f.ID] = f
	}
	targetByID := make(map[string]HeuristicFinding, len(targetFindings))
	for _, f := range targetFindings {
		targetByID[f.ID] = f
	}

	added := []HeuristicFinding{}
	resolved := []HeuristicFinding{}
	addedByKind := map[HeuristicKind]int{}
	resolvedByKind := map[HeuristicKind]int{}

	for _, f := range targetFindings {
		if _, ok := baseByID[f.ID]; !ok {
			added = append(added, f)
			addedByKind[f.Kind]++
		}
	}
	for _, f := range baseFindings {
		if _, ok := targetByID[f.ID]; !ok {
			resolved = append(resolved, f)
			resolvedByKind[f.Kind]++
		}
	}

	sort.Slice(added, func(i, j int) bool { return added[i].ID < added[j].ID })
	sort.Slice(resolved, func(i, j int) bool { return resolved[i].ID < resolved[j].ID })

	summary := HeuristicDeltaSummary{
		AddedCount:     len(added),
		ResolvedCount:  len(resolved),
		AddedByKind:    addedByKind,
		ResolvedByKind: resolvedByKind,
	}
	return summary, added, resolved
}

func hasStructuralChanges(s TopologyDiffSummary) bool {
	return s.AddedServices > 0 || s.RemovedServices > 0 ||
		s.AddedContainers > 0 || s.RemovedContainers > 0 ||
		s.AddedResources > 0 || s.RemovedResources > 0 ||
		s.AddedEdges > 0 || s.RemovedEdges > 0
}

func formatDigestSummary(
	fromLabel, toLabel string,
	hasChanges bool,
	structural TopologyDiffSummary,
	heuristics HeuristicDeltaSummary,
	newFindings, resolvedFindings []HeuristicFinding,
) string {
	if !hasChanges {
		return fmt.Sprintf("No structural or heuristic changes observed between %s and %s.", fromLabel, toLabel)
	}

	lines := []string{
		fmt.Sprintf("Window: %s -> %s", fromLabel, toLabel),
	}

	if parts := structuralParts(structural); len(parts) > 0 {
		lines = append(lines, "Observed: "+strings.Join(parts, ", "))
	}

	if len(newFindings) > 0 {
		lines = append(lines, fmt.Sprintf("Added heuristic observations (%d):", heuristics.AddedCount))
		limit := len(newFindings)
		if limit > maxDigestNewBullets {
			limit = maxDigestNewBullets
		}
		for i := 0; i < limit; i++ {
			lines = append(lines, "- "+safeDigestLabel(newFindings[i].Title, string(newFindings[i].Kind)))
		}
	}

	if len(resolvedFindings) > 0 {
		lines = append(lines, fmt.Sprintf("No longer observed (%d):", heuristics.ResolvedCount))
		limit := len(resolvedFindings)
		if limit > maxDigestResolvedTexts {
			limit = maxDigestResolvedTexts
		}
		for i := 0; i < limit; i++ {
			lines = append(lines, "- "+safeDigestLabel(resolvedFindings[i].Title, string(resolvedFindings[i].Kind)))
		}
	}

	omitted := 0
	if len(newFindings) > maxDigestNewBullets {
		omitted += len(newFindings) - maxDigestNewBullets
	}
	if len(resolvedFindings) > maxDigestResolvedTexts {
		omitted += len(resolvedFindings) - maxDigestResolvedTexts
	}
	if omitted > 0 {
		lines = append(lines, fmt.Sprintf("...and %d more observed changes in Release Diff", omitted))
	}

	return strings.Join(lines, "\n")
}

func formatCompactDeltaText(
	fromLabel, toLabel string,
	hasChanges bool,
	structural TopologyDiffSummary,
	heuristics HeuristicDeltaSummary,
) string {
	if !hasChanges {
		return fmt.Sprintf("No structural or heuristic changes observed between %s and %s.", fromLabel, toLabel)
	}
	parts := structuralParts(structural)
	if heuristics.AddedCount > 0 {
		parts = append(parts, fmt.Sprintf("+%d observed", heuristics.AddedCount))
	}
	if heuristics.ResolvedCount > 0 {
		parts = append(parts, fmt.Sprintf("-%d no longer observed", heuristics.ResolvedCount))
	}
	return fmt.Sprintf("Window %s -> %s: %s", fromLabel, toLabel, strings.Join(parts, ", "))
}

func structuralParts(s TopologyDiffSummary) []string {
	var parts []string
	if s.AddedServices > 0 {
		parts = append(parts, fmt.Sprintf("Added %d service(s)", s.AddedServices))
	}
	if s.RemovedServices > 0 {
		parts = append(parts, fmt.Sprintf("Removed %d service(s)", s.RemovedServices))
	}
	if s.AddedContainers > 0 {
		parts = append(parts, fmt.Sprintf("Added %d container(s)", s.AddedContainers))
	}
	if s.RemovedContainers > 0 {
		parts = append(parts, fmt.Sprintf("Removed %d container(s)", s.RemovedContainers))
	}
	if s.AddedResources > 0 {
		parts = append(parts, fmt.Sprintf("Added %d resource(s)", s.AddedResources))
	}
	if s.RemovedResources > 0 {
		parts = append(parts, fmt.Sprintf("Removed %d resource(s)", s.RemovedResources))
	}
	if s.AddedEdges > 0 {
		parts = append(parts, fmt.Sprintf("Added %d edge(s)", s.AddedEdges))
	}
	if s.RemovedEdges > 0 {
		parts = append(parts, fmt.Sprintf("Removed %d edge(s)", s.RemovedEdges))
	}
	return parts
}

func safeDigestLabel(primary, fallback string) string {
	val := strings.TrimSpace(primary)
	if val == "" {
		val = strings.TrimSpace(fallback)
	}
	val = scrubDigestText(val)
	runes := []rune(val)
	if len(runes) > maxDigestEntityRunes {
		return string(runes[:maxDigestEntityRunes-3]) + "..."
	}
	return val
}

func scrubFindings(findings []HeuristicFinding) []HeuristicFinding {
	out := make([]HeuristicFinding, len(findings))
	for i, f := range findings {
		cp := f
		cp.Title = scrubDigestText(f.Title)
		cp.Fact = scrubDigestText(f.Fact)
		if f.Evidence != nil {
			ev := make([]string, len(f.Evidence))
			for j, e := range f.Evidence {
				ev[j] = scrubDigestText(e)
			}
			cp.Evidence = ev
		}
		out[i] = cp
	}
	return out
}

func scrubDigestText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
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
	cleaned = reURLCredentials.ReplaceAllString(cleaned, "${1}://[redacted]@")
	cleaned = reQuerySecret.ReplaceAllString(cleaned, "${1}[redacted]")
	cleaned = reBearerToken.ReplaceAllString(cleaned, "Bearer [redacted]")
	return cleaned
}
