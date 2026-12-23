package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func main() {
	aineURL := flag.String("aine-url", firstEnv("", "AINE_URL", "ATLAS_URL"), "Live All In Eye (AINE) URL for baseline topology and deep-link (e.g. https://aine.internal)")
	atlasURLAlias := flag.String("atlas-url", "", "Deprecated alias for -aine-url")
	token := flag.String("token", firstEnv("", "AINE_TOKEN", "ATLAS_TOKEN"), "Optional AINE API bearer token")
	workspace := flag.String("workspace", firstEnv(domain.DefaultWorkspaceID, "AINE_WORKSPACE", "ATLAS_WORKSPACE"), "AINE workspace ID")

	baseCompose := flag.String("base-compose", "", "Optional baseline docker-compose.yml (offline mode when -atlas-url is not set)")
	baseK8s := flag.String("base-k8s", "", "Optional baseline Kubernetes YAML (offline mode)")

	prCompose := flag.String("compose", "", "PR branch docker-compose.yml")
	prK8s := flag.String("k8s", "", "PR branch Kubernetes YAML")
	factsPath := flag.String("facts", "", "Optional Iris facts.json for code-level module/file bindings")
	factsService := flag.String("service", "", "Service ID or name associated with -facts (e.g. svc:billing)")

	outPath := flag.String("out", "", "Optional file path to write Markdown report (defaults to stdout)")
	jsonOut := flag.Bool("json", false, "Output structured JSON report instead of Markdown")

	ghRepo := flag.String("github-repo", os.Getenv("GITHUB_REPOSITORY"), "GitHub owner/repo for posting PR comment")
	ghPR := flag.String("github-pr", os.Getenv("GITHUB_PR_NUMBER"), "GitHub Pull Request number")
	ghToken := flag.String("github-token", os.Getenv("GITHUB_TOKEN"), "GitHub token for posting PR comment")

	glURL := flag.String("gitlab-url", envOr("CI_API_V4_URL", ""), "GitLab API v4 base URL")
	glProject := flag.String("gitlab-project", os.Getenv("CI_PROJECT_ID"), "GitLab project ID")
	glMR := flag.String("gitlab-mr", os.Getenv("CI_MERGE_REQUEST_IID"), "GitLab Merge Request IID")
	glToken := flag.String("gitlab-token", os.Getenv("GITLAB_TOKEN"), "GitLab token for posting MR note")

	flag.Parse()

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

	var snapshots []domain.ServiceSnapshot
	if *factsPath != "" {
		raw, err := os.ReadFile(*factsPath)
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
		BaseLabel:   baseLabel,
		TargetLabel: "PR Branch",
		Base:        baseTopo,
		Target:      targetTopo,
		Snapshots:   snapshots,
		AtlasURL:    serverURL,
		WorkspaceID: *workspace,
	})

	var output string
	if *jsonOut {
		b, _ := json.MarshalIndent(report, "", "  ")
		output = string(b) + "\n"
	} else {
		output = domain.RenderPRMarkdown(report)
	}

	if *outPath != "" {
		if err := os.WriteFile(*outPath, []byte(output), 0o644); err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to write %s: %v\n", *outPath, err)
			os.Exit(1)
		}
	} else {
		fmt.Print(output)
	}

	md := domain.RenderPRMarkdown(report)
	if *ghRepo != "" && *ghPR != "" && *ghToken != "" {
		if err := upsertGitHubComment(*ghRepo, *ghPR, *ghToken, md); err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to post GitHub PR comment: %v\n", err)
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "aine-pr: posted comment to GitHub %s#%s\n", *ghRepo, *ghPR)
	}
	if *glURL != "" && *glProject != "" && *glMR != "" && *glToken != "" {
		if err := upsertGitLabNote(*glURL, *glProject, *glMR, *glToken, md); err != nil {
			fmt.Fprintf(os.Stderr, "aine-pr: failed to post GitLab MR note: %v\n", err)
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "aine-pr: posted note to GitLab project %s MR !%s\n", *glProject, *glMR)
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

	url := strings.TrimRight(atlasURL, "/") + "/api/topology"
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return domain.Topology{}, "", err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if workspace != "" {
		req.Header.Set("X-Atlas-Workspace", workspace)
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return domain.Topology{}, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return domain.Topology{}, "", fmt.Errorf("GET %s returned %d: %s", url, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var topo domain.Topology
	if err := json.NewDecoder(resp.Body).Decode(&topo); err != nil {
		return domain.Topology{}, "", err
	}
	return topo, "Live (" + workspace + ")", nil
}

func buildTargetTopology(base domain.Topology, composePath, k8sPath string) (domain.Topology, error) {
	if strings.TrimSpace(composePath) == "" && strings.TrimSpace(k8sPath) == "" {
		return base, nil
	}
	return parseManifestsToTopology(composePath, k8sPath)
}

func parseManifestsToTopology(composePath, k8sPath string) (domain.Topology, error) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		return domain.Topology{}, err
	}
	defer func() { _ = repo.Close() }()
	ctx := context.Background()

	if strings.TrimSpace(composePath) != "" {
		raw, err := os.ReadFile(composePath)
		if err != nil {
			return domain.Topology{}, err
		}
		batch, err := ingest.ParseCompose(raw)
		if err != nil {
			return domain.Topology{}, err
		}
		if err := repo.ApplyBatch(ctx, batch); err != nil {
			return domain.Topology{}, err
		}
	}
	if strings.TrimSpace(k8sPath) != "" {
		raw, err := os.ReadFile(k8sPath)
		if err != nil {
			return domain.Topology{}, err
		}
		batch, err := ingest.ParseKubernetesYAML(raw)
		if err != nil {
			return domain.Topology{}, err
		}
		if err := repo.ApplyBatch(ctx, batch); err != nil {
			return domain.Topology{}, err
		}
	}
	return repo.GetTopology(ctx)
}

func upsertGitHubComment(repo, prNum, token, body string) error {
	client := &http.Client{Timeout: 15 * time.Second}
	listURL := fmt.Sprintf("https://api.github.com/repos/%s/issues/%s/comments?per_page=100", repo, prNum)

	req, _ := http.NewRequest(http.MethodGet, listURL, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/vnd.github+json")

	var existingID int64
	if resp, err := client.Do(req); err == nil {
		var comments []struct {
			ID   int64  `json:"id"`
			Body string `json:"body"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&comments)
		_ = resp.Body.Close()
		for _, c := range comments {
			if strings.Contains(c.Body, domain.PRBotMarker) {
				existingID = c.ID
				break
			}
		}
	}

	payload, _ := json.Marshal(map[string]string{"body": body})
	var method, targetURL string
	if existingID > 0 {
		method = http.MethodPatch
		targetURL = fmt.Sprintf("https://api.github.com/repos/%s/issues/comments/%d", repo, existingID)
	} else {
		method = http.MethodPost
		targetURL = fmt.Sprintf("https://api.github.com/repos/%s/issues/%s/comments", repo, prNum)
	}
	postReq, _ := http.NewRequest(method, targetURL, bytes.NewReader(payload))
	postReq.Header.Set("Authorization", "Bearer "+token)
	postReq.Header.Set("Accept", "application/vnd.github+json")
	postReq.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(postReq)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("github api %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func upsertGitLabNote(apiBase, projectID, mrIID, token, body string) error {
	client := &http.Client{Timeout: 15 * time.Second}
	base := strings.TrimRight(apiBase, "/")
	notesURL := fmt.Sprintf("%s/projects/%s/merge_requests/%s/notes", base, projectID, mrIID)

	var existingID int64
	req, _ := http.NewRequest(http.MethodGet, notesURL+"?per_page=100", nil)
	req.Header.Set("PRIVATE-TOKEN", token)
	if resp, err := client.Do(req); err == nil {
		var notes []struct {
			ID   int64  `json:"id"`
			Body string `json:"body"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&notes)
		_ = resp.Body.Close()
		for _, n := range notes {
			if strings.Contains(n.Body, domain.PRBotMarker) {
				existingID = n.ID
				break
			}
		}
	}

	payload, _ := json.Marshal(map[string]string{"body": body})
	method := http.MethodPost
	targetURL := notesURL
	if existingID > 0 {
		method = http.MethodPut
		targetURL = fmt.Sprintf("%s/%d", notesURL, existingID)
	}
	postReq, _ := http.NewRequest(method, targetURL, bytes.NewReader(payload))
	postReq.Header.Set("PRIVATE-TOKEN", token)
	postReq.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(postReq)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("gitlab api %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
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
