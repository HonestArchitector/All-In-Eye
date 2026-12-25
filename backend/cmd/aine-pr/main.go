package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	maxManifestFiles     = 200
	maxWalkDepth         = 16
	maxManifestFileBytes = ingest.MaxOwnershipBytes // 2 MiB
	maxFactsFileBytes    = 4 << 20                  // 4 MiB
	maxAPIListBytes      = 4 << 20                  // 4 MiB
	maxTopologyRespBytes = 16 << 20                 // 16 MiB
	userAgentHeader      = "aine-pr"
	exitFindingsFailure  = 2
)

var (
	githubRepoRegexp = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	positiveIntReg   = regexp.MustCompile(`^[0-9]+$`)
)

func main() {
	fs := flag.NewFlagSet("aine-pr", flag.ContinueOnError)
	aineURL := fs.String("aine-url", firstEnv("", "AINE_URL", "ATLAS_URL"), "Live All In Eye (AINE) URL for baseline topology and deep-link (e.g. https://aine.internal)")
	atlasURLAlias := fs.String("atlas-url", "", "Deprecated alias for -aine-url")
	token := fs.String("token", firstEnv("", "AINE_TOKEN", "ATLAS_TOKEN"), "Optional AINE API bearer token")
	workspace := fs.String("workspace", firstEnv(domain.DefaultWorkspaceID, "AINE_WORKSPACE", "ATLAS_WORKSPACE"), "AINE workspace ID")

	baseCompose := fs.String("base-compose", "", "Optional comma-separated baseline docker-compose YAML file(s) or directory (offline mode)")
	baseK8s := fs.String("base-k8s", "", "Optional comma-separated baseline Kubernetes YAML file(s) or directory (offline mode)")

	prCompose := fs.String("compose", "", "Comma-separated PR branch docker-compose YAML file(s) or directory")
	prK8s := fs.String("k8s", "", "Comma-separated PR branch Kubernetes YAML file(s) or directory")
	codeownersPath := fs.String("codeowners", "", "Optional path to CODEOWNERS file for service team ownership enrichment")
	catalogPaths := fs.String("catalog", "", "Optional comma-separated Backstage catalog-info.yaml file(s) or directory")
	factsPath := fs.String("facts", "", "Optional Iris facts.json for code-level module/file bindings")
	factsService := fs.String("service", "", "Service ID or name associated with -facts (e.g. svc:billing)")

	mermaidEnabled := fs.Bool("mermaid", true, "Include Mermaid architectural diff diagram in Markdown output")
	failOnFindings := fs.String("fail-on-findings", "none", "Exit with code 2 when new findings match threshold: none | high | any")
	noCommentIfEmpty := fs.Bool("no-comment-if-empty", false, "Skip creating a new PR/MR comment when there are no topology changes (still updates an existing bot comment)")

	outPath := fs.String("out", "", "Optional file path to write report (defaults to stdout)")
	jsonOut := fs.Bool("json", false, "Output structured JSON report instead of Markdown")

	ghAPIURL := fs.String("github-api-url", firstEnv("https://api.github.com", "GITHUB_API_URL"), "GitHub API base URL")
	ghRepo := fs.String("github-repo", os.Getenv("GITHUB_REPOSITORY"), "GitHub owner/repo for posting PR comment")
	ghPR := fs.String("github-pr", os.Getenv("GITHUB_PR_NUMBER"), "GitHub Pull Request number (auto-detected from GITHUB_EVENT_PATH if empty)")
	ghToken := fs.String("github-token", os.Getenv("GITHUB_TOKEN"), "GitHub token for posting PR comment")
	ghOutput := fs.String("github-output", "", "Optional path to write GitHub Actions step outputs (GITHUB_OUTPUT format)")

	glURL := fs.String("gitlab-url", envOr("CI_API_V4_URL", ""), "GitLab API v4 base URL")
	glProject := fs.String("gitlab-project", os.Getenv("CI_PROJECT_ID"), "GitLab project ID")
	glMR := fs.String("gitlab-mr", os.Getenv("CI_MERGE_REQUEST_IID"), "GitLab Merge Request IID")
	glToken := fs.String("gitlab-token", os.Getenv("GITLAB_TOKEN"), "GitLab token for posting MR note")

	if err := fs.Parse(os.Args[1:]); err != nil {
		if err == flag.ErrHelp {
			os.Exit(0)
		}
		os.Exit(1)
	}

	failPolicy, err := validateFailOnFindings(*failOnFindings)
	if err != nil {
		fmt.Fprintf(os.Stderr, "aine-pr: %v\n", err)
		os.Exit(1)
	}

	serverURL := strings.TrimSpace(*aineURL)
	if serverURL == "" {
		serverURL = strings.TrimSpace(*atlasURLAlias)
	}

	baseTopo, baseLabel, err := loadBaseline(serverURL, *token, *workspace, *baseCompose, *baseK8s)
	if err != nil {
		fmt.Fprintf(os.Stderr, "aine-pr: failed to load baseline topology: %v\n", err)
		os.Exit(1)
	}

	targetTopo, err := buildTargetTopology(baseTopo, *prCompose, *prK8s)
	if err != nil {
		fmt.Fprintf(os.Stderr, "aine-pr: failed to parse PR manifests: %v\n", err)
		os.Exit(1)
	}

	// Enrich both baseline and target topologies with ownership metadata when supplied.
	if err := enrichOwnership(&baseTopo, *codeownersPath, *catalogPaths); err != nil {
		fmt.Fprintf(os.Stderr, "aine-pr: failed to apply ownership metadata to baseline: %v\n", err)
		os.Exit(1)
	}
	if err := enrichOwnership(&targetTopo, *codeownersPath, *catalogPaths); err != nil {
		fmt.Fprintf(os.Stderr, "aine-pr: failed to apply ownership metadata to target: %v\n", err)
		os.Exit(1)
	}

	var snapshots []domain.ServiceSnapshot
	if *factsPath != "" {
		raw, err := readFileCapped(*factsPath, maxFactsFileBytes)
		if err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to read facts file %s: %v\n", *factsPath, err)
			os.Exit(1)
		}
		svcID := strings.TrimSpace(*factsService)
		if svcID != "" && !strings.HasPrefix(svcID, "svc:") {
			svcID = ingest.SlugifyID("svc", svcID)
		}
		if svcID == "" && len(targetTopo.Services) == 1 {
			svcID = targetTopo.Services[0].ID
		}
		snapshots = append(snapshots, domain.ServiceSnapshot{
			ServiceID: svcID,
			Version:   "pr",
			FactsJSON: raw,
			UpdatedAt: time.Now().UTC(),
		})
	}

	report := domain.BuildPRReport(domain.PRReportOptions{
		BaseLabel:      baseLabel,
		TargetLabel:    "PR Branch",
		Base:           baseTopo,
		Target:         targetTopo,
		Snapshots:      snapshots,
		AtlasURL:       serverURL,
		WorkspaceID:    *workspace,
		DisableMermaid: !*mermaidEnabled,
	})

	md := domain.RenderPRMarkdown(report)
	var output string
	if *jsonOut {
		b, _ := json.MarshalIndent(report, "", "  ")
		output = string(b) + "\n"
	} else {
		output = md
	}

	if *outPath != "" {
		if err := os.WriteFile(*outPath, []byte(output), 0o600); err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to write %s: %v\n", *outPath, err)
			os.Exit(1)
		}
	} else {
		fmt.Print(output)
	}

	if strings.TrimSpace(*ghOutput) != "" {
		if err := writeGitHubOutputs(*ghOutput, report, *outPath); err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to write github output %s: %v\n", *ghOutput, err)
			os.Exit(1)
		}
	}

	prNumber := strings.TrimSpace(*ghPR)
	if prNumber == "" {
		if detected := detectGitHubPRNumber(os.Getenv("GITHUB_EVENT_PATH")); detected != "" {
			prNumber = detected
		}
	}

	skipCreate := *noCommentIfEmpty && !report.HasChanges
	if *ghRepo != "" && prNumber != "" && *ghToken != "" {
		posted, err := upsertGitHubComment(*ghAPIURL, *ghRepo, prNumber, *ghToken, md, skipCreate)
		if err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to post GitHub PR comment: %v\n", err)
			os.Exit(1)
		}
		if posted {
			fmt.Fprintf(os.Stderr, "aine-pr: posted comment to GitHub %s#%s\n", *ghRepo, prNumber)
		} else {
			fmt.Fprintf(os.Stderr, "aine-pr: skipped creating new comment on GitHub %s#%s (no topology changes)\n", *ghRepo, prNumber)
		}
	}
	if *glURL != "" && *glProject != "" && *glMR != "" && *glToken != "" {
		posted, err := upsertGitLabNote(*glURL, *glProject, *glMR, *glToken, md, skipCreate)
		if err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to post GitLab MR note: %v\n", err)
			os.Exit(1)
		}
		if posted {
			fmt.Fprintf(os.Stderr, "aine-pr: posted note to GitLab project %s MR !%s\n", *glProject, *glMR)
		} else {
			fmt.Fprintf(os.Stderr, "aine-pr: skipped creating new note on GitLab project %s MR !%s (no topology changes)\n", *glProject, *glMR)
		}
	}

	if shouldFailOnFindings(failPolicy, report.NewFindings) {
		fmt.Fprintf(os.Stderr, "aine-pr: failing with exit code %d due to -fail-on-findings=%s (%d new finding(s))\n",
			exitFindingsFailure, failPolicy, len(report.NewFindings))
		os.Exit(exitFindingsFailure)
	}
}

func validateFailOnFindings(raw string) (string, error) {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" {
		return "none", nil
	}
	switch v {
	case "none", "high", "any":
		return v, nil
	default:
		return "", fmt.Errorf("invalid -fail-on-findings value %q (allowed: none, high, any)", raw)
	}
}

func shouldFailOnFindings(policy string, findings []domain.HeuristicFinding) bool {
	if len(findings) == 0 {
		return false
	}
	switch policy {
	case "any":
		return true
	case "high":
		for _, f := range findings {
			if f.Confidence >= 0.8 ||
				f.ConfidenceLevel == domain.ConfidenceHigh ||
				f.Kind == domain.HeuristicSharedDBTable ||
				f.Kind == domain.HeuristicDistributedCycle {
				return true
			}
		}
		return false
	default:
		return false
	}
}

func newHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func loadBaseline(atlasURL, token, workspace, baseCompose, baseK8s string) (domain.Topology, string, error) {
	if strings.TrimSpace(baseCompose) != "" || strings.TrimSpace(baseK8s) != "" {
		topo, err := parseManifestsToTopology(baseCompose, baseK8s)
		return topo, "Base Branch", err
	}
	if strings.TrimSpace(atlasURL) == "" {
		return domain.Topology{SchemaVersion: domain.SchemaVersion}, "Empty Baseline", nil
	}

	baseURL, err := validateHTTPBaseURL(atlasURL)
	if err != nil {
		return domain.Topology{}, "", fmt.Errorf("invalid AINE server URL: %w", err)
	}
	endpoint := baseURL + "/api/topology"
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return domain.Topology{}, "", err
	}
	req.Header.Set("User-Agent", userAgentHeader)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if workspace != "" {
		req.Header.Set("X-Atlas-Workspace", workspace)
	}
	client := newHTTPClient()
	resp, err := client.Do(req)
	if err != nil {
		return domain.Topology{}, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return domain.Topology{}, "", fmt.Errorf("GET %s returned %d: %s", endpoint, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var topo domain.Topology
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxTopologyRespBytes)).Decode(&topo); err != nil {
		return domain.Topology{}, "", err
	}
	return topo, "Live (" + workspace + ")", nil
}

func buildTargetTopology(base domain.Topology, composeSpec, k8sSpec string) (domain.Topology, error) {
	if strings.TrimSpace(composeSpec) == "" && strings.TrimSpace(k8sSpec) == "" {
		return base, nil
	}
	return parseManifestsToTopology(composeSpec, k8sSpec)
}

func parseManifestsToTopology(composeSpec, k8sSpec string) (domain.Topology, error) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		return domain.Topology{}, err
	}
	defer func() { _ = repo.Close() }()
	ctx := context.Background()

	composeFiles, err := resolveManifestPaths(composeSpec)
	if err != nil {
		return domain.Topology{}, fmt.Errorf("resolve compose paths: %w", err)
	}
	for _, path := range composeFiles {
		raw, err := readFileCapped(path, maxManifestFileBytes)
		if err != nil {
			return domain.Topology{}, fmt.Errorf("read compose file %s: %w", path, err)
		}
		batch, err := ingest.ParseCompose(raw)
		if err != nil {
			return domain.Topology{}, fmt.Errorf("parse compose file %s: %w", path, err)
		}
		if err := repo.ApplyBatch(ctx, batch); err != nil {
			return domain.Topology{}, err
		}
	}

	k8sFiles, err := resolveManifestPaths(k8sSpec)
	if err != nil {
		return domain.Topology{}, fmt.Errorf("resolve k8s paths: %w", err)
	}
	for _, path := range k8sFiles {
		raw, err := readFileCapped(path, maxManifestFileBytes)
		if err != nil {
			return domain.Topology{}, fmt.Errorf("read k8s file %s: %w", path, err)
		}
		batch, err := ingest.ParseKubernetesYAML(raw)
		if err != nil {
			return domain.Topology{}, fmt.Errorf("parse k8s file %s: %w", path, err)
		}
		if err := repo.ApplyBatch(ctx, batch); err != nil {
			return domain.Topology{}, err
		}
	}
	return repo.GetTopology(ctx)
}

// enrichOwnership enriches existing services with Backstage catalog and CODEOWNERS metadata.
// Precedence: explicit manifest labels > Backstage catalog > CODEOWNERS.
// Services with OwnerLocked=true are never overwritten.
func enrichOwnership(topo *domain.Topology, codeownersPath, catalogSpec string) error {
	if topo == nil || len(topo.Services) == 0 {
		return nil
	}

	svcIdx := make(map[string]int, len(topo.Services))
	for i := range topo.Services {
		svcIdx[topo.Services[i].ID] = i
	}

	if strings.TrimSpace(catalogSpec) != "" {
		files, err := resolveManifestPaths(catalogSpec)
		if err != nil {
			return fmt.Errorf("resolve catalog paths: %w", err)
		}
		for _, path := range files {
			raw, err := readFileCapped(path, maxManifestFileBytes)
			if err != nil {
				return fmt.Errorf("read catalog file %s: %w", path, err)
			}
			batch, _, err := ingest.ParseBackstageCatalog(raw)
			if err != nil {
				return fmt.Errorf("parse catalog file %s: %w", path, err)
			}
			for _, catSvc := range batch.Services {
				i, ok := svcIdx[catSvc.ID]
				if !ok {
					continue
				}
				svc := &topo.Services[i]
				if !svc.OwnerLocked && svc.Owner == "" && catSvc.Owner != "" {
					svc.Owner = catSvc.Owner
				}
				if svc.Domain == "" && catSvc.Domain != "" {
					svc.Domain = catSvc.Domain
				}
				if svc.Catalog == nil && catSvc.Catalog != nil {
					copied := *catSvc.Catalog
					svc.Catalog = &copied
				}
			}
		}
	}

	if path := strings.TrimSpace(codeownersPath); path != "" {
		raw, err := readFileCapped(path, maxManifestFileBytes)
		if err != nil {
			return fmt.Errorf("read CODEOWNERS file %s: %w", path, err)
		}
		batch, _, _, err := ingest.ParseCodeowners(raw, topo.Services)
		if err != nil {
			return fmt.Errorf("parse CODEOWNERS file %s: %w", path, err)
		}
		for _, updated := range batch.Services {
			i, ok := svcIdx[updated.ID]
			if !ok {
				continue
			}
			svc := &topo.Services[i]
			if !svc.OwnerLocked && svc.Owner == "" && updated.Owner != "" {
				svc.Owner = updated.Owner
			}
		}
	}

	return nil
}

// resolveManifestPaths splits a comma-separated list of file/directory paths and recursively
// expands directories into deterministically sorted .yaml/.yml files (capped at maxManifestFiles).
func resolveManifestPaths(spec string) ([]string, error) {
	if strings.TrimSpace(spec) == "" {
		return nil, nil
	}
	seen := make(map[string]bool)
	var files []string
	addFile := func(p string) error {
		cleaned := filepath.Clean(p)
		if seen[cleaned] {
			return nil
		}
		if len(files) >= maxManifestFiles {
			return fmt.Errorf("exceeded maximum manifest file limit of %d", maxManifestFiles)
		}
		seen[cleaned] = true
		files = append(files, cleaned)
		return nil
	}

	for _, part := range strings.Split(spec, ",") {
		entry := strings.TrimSpace(part)
		if entry == "" {
			continue
		}
		info, err := os.Lstat(entry)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("symlinks are not allowed in manifest paths: %s", entry)
		}
		if !info.IsDir() {
			if !info.Mode().IsRegular() {
				return nil, fmt.Errorf("non-regular file is not allowed in manifest paths: %s", entry)
			}
			if err := addFile(entry); err != nil {
				return nil, err
			}
			continue
		}
		rootClean := filepath.Clean(entry)
		err = filepath.WalkDir(rootClean, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if d.Type()&fs.ModeSymlink != 0 {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				rel, relErr := filepath.Rel(rootClean, path)
				if relErr == nil && rel != "." {
					depth := strings.Count(rel, string(filepath.Separator)) + 1
					if depth > maxWalkDepth {
						return fs.SkipDir
					}
				}
				return nil
			}
			ext := strings.ToLower(filepath.Ext(d.Name()))
			if ext != ".yaml" && ext != ".yml" {
				return nil
			}
			return addFile(path)
		})
		if err != nil {
			return nil, err
		}
	}

	sort.Strings(files)
	return files, nil
}

func readFileCapped(path string, maxBytes int64) ([]byte, error) {
	linfo, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if linfo.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("refusing to read symlink: %s", path)
	}
	if !linfo.Mode().IsRegular() {
		return nil, fmt.Errorf("refusing to read non-regular file: %s", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	if info, err := f.Stat(); err == nil {
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("refusing to read non-regular file: %s", path)
		}
		if info.Size() > maxBytes {
			return nil, fmt.Errorf("file exceeds maximum size of %d bytes", maxBytes)
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum size of %d bytes", maxBytes)
	}
	return data, nil
}

func writeGitHubOutputs(path string, report domain.PRReport, reportPath string) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	teams := make([]string, 0, len(report.AffectedTeams))
	for _, t := range report.AffectedTeams {
		teams = append(teams, sanitizeOutputValue(t))
	}

	lines := []string{
		fmt.Sprintf("has_changes=%t", report.HasChanges),
		fmt.Sprintf("added_services=%d", report.Diff.Summary.AddedServices),
		fmt.Sprintf("removed_services=%d", report.Diff.Summary.RemovedServices),
		fmt.Sprintf("added_edges=%d", report.Diff.Summary.AddedEdges),
		fmt.Sprintf("removed_edges=%d", report.Diff.Summary.RemovedEdges),
		fmt.Sprintf("blast_radius_count=%d", len(report.BlastRadiusDetails)),
		fmt.Sprintf("affected_teams=%s", strings.Join(teams, ",")),
		fmt.Sprintf("new_findings_count=%d", len(report.NewFindings)),
		fmt.Sprintf("report_path=%s", sanitizeOutputValue(reportPath)),
	}
	_, err = f.WriteString(strings.Join(lines, "\n") + "\n")
	return err
}

func sanitizeOutputValue(raw string) string {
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
	return strings.TrimSpace(b.String())
}

func detectGitHubPRNumber(eventPath string) string {
	p := strings.TrimSpace(eventPath)
	if p == "" {
		return ""
	}
	raw, err := readFileCapped(p, maxFactsFileBytes)
	if err != nil {
		return ""
	}
	var payload struct {
		PullRequest struct {
			Number int `json:"number"`
		} `json:"pull_request"`
		Number int `json:"number"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	if payload.PullRequest.Number > 0 {
		return strconv.Itoa(payload.PullRequest.Number)
	}
	if payload.Number > 0 {
		return strconv.Itoa(payload.Number)
	}
	return ""
}

func validateHTTPBaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", err
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("unsupported URL scheme %q (expected http or https)", u.Scheme)
	}
	if u.Hostname() == "" {
		return "", fmt.Errorf("URL hostname is empty")
	}
	if u.User != nil {
		return "", fmt.Errorf("URL must not contain userinfo credentials")
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("URL must not contain query parameters or fragments")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func validateGitHubTarget(apiBase, repo, prNum string) (string, error) {
	base, err := validateHTTPBaseURL(apiBase)
	if err != nil {
		return "", fmt.Errorf("invalid github-api-url: %w", err)
	}
	if !githubRepoRegexp.MatchString(repo) {
		return "", fmt.Errorf("invalid github-repo %q (expected owner/repo)", repo)
	}
	for _, seg := range strings.Split(repo, "/") {
		if seg == "." || seg == ".." {
			return "", fmt.Errorf("invalid github-repo segment %q", seg)
		}
	}
	if !positiveIntReg.MatchString(prNum) {
		return "", fmt.Errorf("invalid github-pr %q (expected positive integer)", prNum)
	}
	n, err := strconv.Atoi(prNum)
	if err != nil || n <= 0 {
		return "", fmt.Errorf("invalid github-pr %q (expected positive integer)", prNum)
	}
	return base, nil
}

func upsertGitHubComment(apiBase, repo, prNum, token, body string, skipCreateIfMissing bool) (bool, error) {
	base, err := validateGitHubTarget(apiBase, repo, prNum)
	if err != nil {
		return false, err
	}

	client := newHTTPClient()
	listURL := fmt.Sprintf("%s/repos/%s/issues/%s/comments?per_page=100", base, repo, prNum)

	req, err := http.NewRequest(http.MethodGet, listURL, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", userAgentHeader)

	var existingID int64
	respList, err := client.Do(req)
	if err != nil {
		return false, fmt.Errorf("github api list comments failed: %w", err)
	}
	if respList.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(respList.Body, 512))
		_ = respList.Body.Close()
		return false, fmt.Errorf("github api list comments returned %d: %s", respList.StatusCode, strings.TrimSpace(string(raw)))
	}
	var comments []struct {
		ID   int64  `json:"id"`
		Body string `json:"body"`
	}
	_ = json.NewDecoder(io.LimitReader(respList.Body, maxAPIListBytes)).Decode(&comments)
	_ = respList.Body.Close()
	for _, c := range comments {
		if strings.HasPrefix(strings.TrimSpace(c.Body), domain.PRBotMarker) {
			existingID = c.ID
			break
		}
	}

	if existingID == 0 && skipCreateIfMissing {
		return false, nil
	}

	payload, err := json.Marshal(map[string]string{"body": body})
	if err != nil {
		return false, err
	}
	var method, targetURL string
	if existingID > 0 {
		method = http.MethodPatch
		targetURL = fmt.Sprintf("%s/repos/%s/issues/comments/%d", base, repo, existingID)
	} else {
		method = http.MethodPost
		targetURL = fmt.Sprintf("%s/repos/%s/issues/%s/comments", base, repo, prNum)
	}
	postReq, err := http.NewRequest(method, targetURL, bytes.NewReader(payload))
	if err != nil {
		return false, err
	}
	postReq.Header.Set("Authorization", "Bearer "+token)
	postReq.Header.Set("Accept", "application/vnd.github+json")
	postReq.Header.Set("Content-Type", "application/json")
	postReq.Header.Set("User-Agent", userAgentHeader)

	resp, err := client.Do(postReq)
	if err != nil {
		return false, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return false, fmt.Errorf("github api %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return true, nil
}

func validatePathToken(val, name string) error {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" || trimmed == "." || trimmed == ".." || strings.Contains(trimmed, "..") {
		return fmt.Errorf("invalid %s %q", name, val)
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("invalid control character in %s", name)
		}
	}
	return nil
}

func upsertGitLabNote(apiBase, projectID, mrIID, token, body string, skipCreateIfMissing bool) (bool, error) {
	base, err := validateHTTPBaseURL(apiBase)
	if err != nil {
		return false, fmt.Errorf("invalid gitlab-url: %w", err)
	}
	if err := validatePathToken(projectID, "gitlab-project"); err != nil {
		return false, err
	}
	if !positiveIntReg.MatchString(mrIID) {
		return false, fmt.Errorf("invalid gitlab-mr %q (expected positive integer)", mrIID)
	}
	if n, err := strconv.Atoi(mrIID); err != nil || n <= 0 {
		return false, fmt.Errorf("invalid gitlab-mr %q (expected positive integer)", mrIID)
	}

	client := newHTTPClient()
	notesURL := fmt.Sprintf("%s/projects/%s/merge_requests/%s/notes",
		base, url.PathEscape(projectID), url.PathEscape(mrIID))

	var existingID int64
	req, err := http.NewRequest(http.MethodGet, notesURL+"?per_page=100", nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("PRIVATE-TOKEN", token)
	req.Header.Set("User-Agent", userAgentHeader)

	respList, err := client.Do(req)
	if err != nil {
		return false, fmt.Errorf("gitlab api list notes failed: %w", err)
	}
	if respList.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(respList.Body, 512))
		_ = respList.Body.Close()
		return false, fmt.Errorf("gitlab api list notes returned %d: %s", respList.StatusCode, strings.TrimSpace(string(raw)))
	}
	var notes []struct {
		ID   int64  `json:"id"`
		Body string `json:"body"`
	}
	_ = json.NewDecoder(io.LimitReader(respList.Body, maxAPIListBytes)).Decode(&notes)
	_ = respList.Body.Close()
	for _, n := range notes {
		if strings.HasPrefix(strings.TrimSpace(n.Body), domain.PRBotMarker) {
			existingID = n.ID
			break
		}
	}

	if existingID == 0 && skipCreateIfMissing {
		return false, nil
	}

	payload, err := json.Marshal(map[string]string{"body": body})
	if err != nil {
		return false, err
	}
	method := http.MethodPost
	targetURL := notesURL
	if existingID > 0 {
		method = http.MethodPut
		targetURL = fmt.Sprintf("%s/%d", notesURL, existingID)
	}
	postReq, err := http.NewRequest(method, targetURL, bytes.NewReader(payload))
	if err != nil {
		return false, err
	}
	postReq.Header.Set("PRIVATE-TOKEN", token)
	postReq.Header.Set("Content-Type", "application/json")
	postReq.Header.Set("User-Agent", userAgentHeader)

	resp, err := client.Do(postReq)
	if err != nil {
		return false, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return false, fmt.Errorf("gitlab api %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return true, nil
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func firstEnv(fallback string, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return fallback
}
