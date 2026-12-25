package notify

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf16"
)

func TestWebhookDispatcherFormats(t *testing.T) {
	var received []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		received = append(received, body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	d := NewDispatcherWithOptions([]WebhookConfig{
		{Name: "slack-ops", Format: "slack", URL: srv.URL, Events: []string{"topology.drift"}},
		{Name: "teams-arch", Format: "teams", URL: srv.URL, Events: []string{"topology.drift"}},
		{Name: "tg-bot", Format: "telegram", URL: srv.URL, ChatID: "-100123", Events: []string{"topology.drift"}},
		{Name: "ignored-hook", Format: "generic", URL: srv.URL, Events: []string{"draft.commented"}},
	}, Options{AllowPrivateNetworks: true})

	err := d.Dispatch(context.Background(), Event{
		Type:        "topology.drift",
		WorkspaceID: "prod",
		Title:       "Topology Drift Detected",
		Summary:     "+2 edges, +1 service",
		Actor:       "k8s-scraper",
	})
	if err != nil {
		t.Fatalf("Dispatch failed: %v", err)
	}
	if len(received) != 3 {
		t.Fatalf("expected 3 matching webhooks delivered, got %d", len(received))
	}
	if txt, _ := received[0]["text"].(string); !strings.Contains(txt, "Topology Drift Detected") {
		t.Fatalf("unexpected slack payload: %+v", received[0])
	}
	if cardType, _ := received[1]["@type"].(string); cardType != "MessageCard" {
		t.Fatalf("unexpected teams payload: %+v", received[1])
	}
	if chatID, _ := received[2]["chat_id"].(string); chatID != "-100123" {
		t.Fatalf("unexpected telegram payload: %+v", received[2])
	}
}

func TestWebhookSSRFDefaultBlocksPrivateAndMetadata(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	blockedURLs := []string{
		srv.URL,
		"http://[::1]:8080/hook",
		"http://[::ffff:127.0.0.1]:8080/hook",
		"http://169.254.169.254/latest/meta-data/",
		"http://[::ffff:169.254.169.254]/latest/meta-data/",
		"http://10.0.0.1/hook",
		"file:///etc/passwd",
	}

	for _, target := range blockedURLs {
		t.Run(target, func(t *testing.T) {
			d := NewDispatcher([]WebhookConfig{{Name: "test", Format: "generic", URL: target}})
			err := d.Dispatch(context.Background(), Event{Type: "topology.drift", Title: "Test"})
			if err == nil {
				t.Fatalf("expected default dispatcher to block %s", target)
			}
		})
	}
}

func TestWebhookSSRFAllowPrivateStillBlocksLinkLocalMetadata(t *testing.T) {
	for _, target := range []string{
		"http://169.254.169.254/latest/meta-data/",
		"http://[::ffff:169.254.169.254]/latest/meta-data/",
	} {
		t.Run(target, func(t *testing.T) {
			d := NewDispatcherWithOptions(
				[]WebhookConfig{{Name: "meta", Format: "generic", URL: target}},
				Options{AllowPrivateNetworks: true},
			)
			err := d.Dispatch(context.Background(), Event{Type: "topology.drift", Title: "Test"})
			if err == nil || !strings.Contains(err.Error(), "blocked") {
				t.Fatalf("expected link-local metadata IP to stay blocked for %s, got %v", target, err)
			}
		})
	}
}

func TestWebhookSSRFBlocksMaliciousRedirects(t *testing.T) {
	for _, location := range []string{
		"http://169.254.169.254/latest/meta-data/",
		"file:///etc/passwd",
	} {
		t.Run(location, func(t *testing.T) {
			redirSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, location, http.StatusFound)
			}))
			defer redirSrv.Close()

			d := NewDispatcherWithOptions(
				[]WebhookConfig{{Name: "redir", Format: "generic", URL: redirSrv.URL}},
				Options{AllowPrivateNetworks: true},
			)
			err := d.Dispatch(context.Background(), Event{Type: "topology.drift", Title: "Test"})
			if err == nil {
				t.Fatalf("expected redirect to %s to be blocked", location)
			}
		})
	}
}

func TestIsBlockedIPTransitionAndSpecialRanges(t *testing.T) {
	blocked := []string{
		"0.0.0.1",
		"255.255.255.255",
		"64:ff9b::1",
		"2002::1",
		"2001::1",
	}
	for _, raw := range blocked {
		ip := netip.MustParseAddr(raw)
		if !isBlockedIP(ip, false) {
			t.Fatalf("expected %s blocked when allowPrivate=false", raw)
		}
		if !isBlockedIP(ip, true) {
			t.Fatalf("expected %s blocked even when allowPrivate=true", raw)
		}
	}
}

func TestWebhookCheckRedirectBlocksHTTPSDowngrade(t *testing.T) {
	d := NewDispatcher(nil)
	prevReq, _ := http.NewRequest(http.MethodPost, "https://hooks.example.com/start", nil)
	nextReq, _ := http.NewRequest(http.MethodGet, "http://hooks.example.com/downgrade", nil)
	err := d.client.CheckRedirect(nextReq, []*http.Request{prevReq})
	if err == nil || !strings.Contains(err.Error(), "https to http") {
		t.Fatalf("expected https->http redirect downgrade error, got %v", err)
	}
}

func TestTelegramMarkdownV2Escaping(t *testing.T) {
	raw, err := BuildPayload(
		WebhookConfig{Format: "telegram", ChatID: "-100999"},
		Event{
			Type:        "topology.drift",
			WorkspaceID: "fintech-k8s`prod\\1",
			Title:       "[prod] *drift* on orders_db!",
			Summary:     "edge (a-b) -> c.d [v1+2]=3~4>5#6|{7}",
			Actor:       "ci`bot\\agent",
			Link:        "https://aine.example.com/ws/fintech-k8s?a=1&b=2.0",
		},
	)
	if err != nil {
		t.Fatalf("BuildPayload failed: %v", err)
	}

	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("unmarshal payload failed: %v", err)
	}
	if mode, _ := payload["parse_mode"].(string); mode != "MarkdownV2" {
		t.Fatalf("expected parse_mode MarkdownV2, got %q", mode)
	}
	txt, _ := payload["text"].(string)

	wantParts := []string{
		`*All In Eye — \[prod\] \*drift\* on orders\_db\!*`,
		`edge \(a\-b\) \-\> c\.d \[v1\+2\]\=3\~4\>5\#6\|\{7\}`,
		"Workspace: `fintech-k8s\\`prod\\\\1`",
		" · Actor: `ci\\`bot\\\\agent`",
		"[Open Release Diff](https://aine.example.com/ws/fintech-k8s?a=1&b=2.0)",
	}
	for _, part := range wantParts {
		if !strings.Contains(txt, part) {
			t.Fatalf("expected telegram text to contain %q, got:\n%s", part, txt)
		}
	}
}

func TestWebhookWorkspaceScopingAndMatchingCount(t *testing.T) {
	var hits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits = append(hits, r.URL.Path)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	var nilDisp *Dispatcher
	if nilDisp.MatchingCount("topology.drift", "prod") != 0 {
		t.Fatalf("expected nil dispatcher MatchingCount=0")
	}

	d := NewDispatcherWithOptions([]WebhookConfig{
		{Name: "global", Format: "generic", URL: srv.URL + "/global"},
		{Name: "prod-only", Format: "generic", URL: srv.URL + "/prod", Events: []string{"topology.drift"}, Workspaces: []string{" Prod ", "staging"}},
		{Name: "board-only", Format: "generic", URL: srv.URL + "/board", Events: []string{"draft.commented"}},
		{Name: "empty-url", Format: "generic", URL: "   ", Events: []string{"topology.drift"}},
	}, Options{AllowPrivateNetworks: true})

	if got := d.MatchingCount("topology.drift", "prod"); got != 2 {
		t.Fatalf("expected MatchingCount(topology.drift, prod)=2, got %d", got)
	}
	if got := d.MatchingCount("topology.drift", "dev"); got != 1 {
		t.Fatalf("expected MatchingCount(topology.drift, dev)=1, got %d", got)
	}

	if err := d.Dispatch(context.Background(), Event{Type: "topology.drift", WorkspaceID: "PROD", Title: "Weekly Digest"}); err != nil {
		t.Fatalf("Dispatch prod failed: %v", err)
	}
	if len(hits) != 2 || hits[0] != "/global" || hits[1] != "/prod" {
		t.Fatalf("unexpected webhook hits for prod: %v", hits)
	}

	hits = nil
	if err := d.Dispatch(context.Background(), Event{Type: "topology.drift", WorkspaceID: "sandbox", Title: "Weekly Digest"}); err != nil {
		t.Fatalf("Dispatch sandbox failed: %v", err)
	}
	if len(hits) != 1 || hits[0] != "/global" {
		t.Fatalf("unexpected webhook hits for sandbox: %v", hits)
	}
}

func TestWebhookErrorRedactsSecretsAndBotTokens(t *testing.T) {
	secretToken := "123456:ABC-DEF-SUPER-SECRET-TOKEN"
	secretQuery := "apiKey=top-secret-value"
	secretURL := "https://user:s3cr3tpass@127.0.0.1:1/bot" + secretToken + "/sendMessage?" + secretQuery

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	d := NewDispatcherWithOptions([]WebhookConfig{
		{Name: "ops-telegram", Format: "telegram", URL: secretURL, ChatID: "-100"},
	}, Options{AllowPrivateNetworks: true})

	err := d.Dispatch(ctx, Event{Type: "topology.drift", WorkspaceID: "prod", Title: "Digest"})
	if err == nil {
		t.Fatalf("expected dispatch error for unreachable endpoint")
	}
	msg := err.Error()
	for _, forbidden := range []string{secretToken, secretQuery, "s3cr3tpass", "user:", secretURL} {
		if strings.Contains(msg, forbidden) {
			t.Fatalf("dispatch error leaked secret %q: %s", forbidden, msg)
		}
	}
	if !strings.Contains(msg, `webhook "ops-telegram"`) {
		t.Fatalf("expected sanitized webhook name in error, got: %s", msg)
	}

	// Unnamed webhook uses #<index>
	d2 := NewDispatcherWithOptions([]WebhookConfig{
		{Format: "generic", URL: "://bad-url/" + secretToken},
	}, Options{AllowPrivateNetworks: true})
	err2 := d2.Dispatch(context.Background(), Event{Type: "topology.drift", Title: "Digest"})
	if err2 == nil {
		t.Fatalf("expected parse error")
	}
	if strings.Contains(err2.Error(), secretToken) || !strings.Contains(err2.Error(), "webhook #1") {
		t.Fatalf("unexpected unnamed webhook parse error: %s", err2.Error())
	}

	// Non-2xx status error format
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer failSrv.Close()
	d3 := NewDispatcherWithOptions([]WebhookConfig{
		{Name: "ops-slack", Format: "slack", URL: failSrv.URL + "/hooks/" + secretToken},
	}, Options{AllowPrivateNetworks: true})
	err3 := d3.Dispatch(context.Background(), Event{Type: "topology.drift", Title: "Digest"})
	if err3 == nil || !strings.Contains(err3.Error(), `webhook "ops-slack": returned HTTP 429`) || strings.Contains(err3.Error(), secretToken) {
		t.Fatalf("unexpected HTTP 429 error: %v", err3)
	}

	// Prefixed URLs and nested *url.Error are scrubbed completely
	nested := &url.Error{
		Op:  "Post",
		URL: "https://api.telegram.org/bot999:XYZ/sendMessage",
		Err: &url.Error{
			Op:  "Get",
			URL: "https://api.telegram.org/bot999:XYZ/sendMessage",
			Err: errors.New("dial failed for url=https://api.telegram.org/bot999:XYZ/sendMessage"),
		},
	}
	scrubbedErr := sanitizeDispatchError(`"tg"`, "https://api.telegram.org/other", nested)
	if strings.Contains(scrubbedErr.Error(), "bot999") || strings.Contains(scrubbedErr.Error(), "XYZ") || strings.Contains(scrubbedErr.Error(), "sendMessage") {
		t.Fatalf("nested url error leaked prefixed bot token URL: %s", scrubbedErr.Error())
	}
	if !strings.Contains(scrubbedErr.Error(), "url=https://api.telegram.org") {
		t.Fatalf("expected scrubbed scheme+host in error, got: %s", scrubbedErr.Error())
	}
}

func TestSlackTeamsAndTelegramHardening(t *testing.T) {
	ev := Event{
		Type:        "topology.drift",
		WorkspaceID: "ws-prod\n<!channel>`spoof`",
		Title:       "Digest\r\n<https://evil.test|Click>",
		Summary:     "<!here> [phish](https://evil.test) ![](https://track.test/p.png) *bold* _it_ `code`",
		Actor:       "bot\x00\nname`inject`",
		Link:        "https://aine.example.com/?workspace=ws-prod&diffFrom=a&diffTo=b",
	}

	// Slack escaping + explicit validated link label
	slackRaw, err := BuildPayload(WebhookConfig{Format: "slack"}, ev)
	if err != nil {
		t.Fatalf("slack BuildPayload failed: %v", err)
	}
	var slack map[string]any
	_ = json.Unmarshal(slackRaw, &slack)
	slackText, _ := slack["text"].(string)
	if strings.Contains(slackText, "<!channel>") || strings.Contains(slackText, "<!here>") || strings.Contains(slackText, "<https://evil.test|Click>") {
		t.Fatalf("slack payload failed to escape injection: %s", slackText)
	}
	if strings.Contains(slackText, "`spoof`") || strings.Contains(slackText, "`inject`") {
		t.Fatalf("slack payload failed to strip backticks from inline code spans: %s", slackText)
	}
	if !strings.Contains(slackText, "<https://aine.example.com/?workspace=ws-prod&amp;diffFrom=a&amp;diffTo=b|Open Release Diff>") {
		t.Fatalf("slack payload missing safe validated link with &amp; escaping: %s", slackText)
	}

	// Generic payload sanitizes single-line fields and rejects unsafe links
	genericRaw, err := BuildPayload(WebhookConfig{Format: "generic"}, Event{
		Type:        "topology.drift",
		WorkspaceID: "prod\nws",
		Title:       "Digest\r\nTitle",
		Actor:       "ci\tbot\x00",
		Link:        "javascript:alert(1)",
	})
	if err != nil {
		t.Fatalf("generic BuildPayload failed: %v", err)
	}
	var genericEv Event
	if err := json.Unmarshal(genericRaw, &genericEv); err != nil {
		t.Fatalf("generic unmarshal failed: %v", err)
	}
	if genericEv.Link != "" {
		t.Fatalf("generic payload retained unsafe link: %q", genericEv.Link)
	}
	if genericEv.Title != "Digest Title" || genericEv.WorkspaceID != "prod ws" || genericEv.Actor != "ci bot" {
		t.Fatalf("generic payload did not sanitize single-line fields: %+v", genericEv)
	}

	// Teams Markdown/HTML/image escaping + structured potentialAction
	teamsRaw, err := BuildPayload(WebhookConfig{Format: "teams"}, ev)
	if err != nil {
		t.Fatalf("teams BuildPayload failed: %v", err)
	}
	var teams map[string]any
	_ = json.Unmarshal(teamsRaw, &teams)
	teamsText, _ := teams["text"].(string)
	if strings.Contains(teamsText, "[phish](https://evil.test)") || strings.Contains(teamsText, "![](https://track.test/p.png)") || strings.Contains(teamsText, "<!here>") {
		t.Fatalf("teams payload failed to escape markdown/html: %s", teamsText)
	}
	if !strings.Contains(teamsText, "Workspace:") || !strings.Contains(teamsText, "Actor:") {
		t.Fatalf("teams payload missing Workspace/Actor context: %s", teamsText)
	}
	actions, ok := teams["potentialAction"].([]any)
	if !ok || len(actions) != 1 {
		t.Fatalf("teams payload missing potentialAction: %+v", teams["potentialAction"])
	}

	// Invalid link must be dropped across all platforms
	badLinkEv := Event{
		Type:  "topology.drift",
		Title: "Bad link",
		Link:  "javascript:alert(1)",
	}
	slackBad, _ := BuildPayload(WebhookConfig{Format: "slack"}, badLinkEv)
	if strings.Contains(string(slackBad), "javascript:") || strings.Contains(string(slackBad), "Open Release Diff") {
		t.Fatalf("slack did not reject bad link: %s", string(slackBad))
	}
	teamsBad, _ := BuildPayload(WebhookConfig{Format: "teams"}, badLinkEv)
	if strings.Contains(string(teamsBad), "potentialAction") {
		t.Fatalf("teams did not reject bad link: %s", string(teamsBad))
	}

	// Telegram newline stripping, link escaping, and <= 4000 UTF-16 truncation without splitting escapes
	longSummary := strings.Repeat("svc.a->db_b(v1)+", 600)
	tgRaw, err := BuildPayload(
		WebhookConfig{Format: "telegram", ChatID: "-100"},
		Event{
			Type:        "topology.drift",
			WorkspaceID: "prod\nspoof",
			Title:       "Weekly\r\nDigest",
			Summary:     longSummary,
			Actor:       "ci\r\nbot",
			Link:        "https://aine.example.com/diff?a=1)&b=\\2",
		},
	)
	if err != nil {
		t.Fatalf("telegram BuildPayload failed: %v", err)
	}
	var tg map[string]any
	_ = json.Unmarshal(tgRaw, &tg)
	tgText, _ := tg["text"].(string)
	if len(utf16.Encode([]rune(tgText))) > maxTelegramUTF16Len {
		t.Fatalf("telegram text exceeded %d UTF-16 units: %d", maxTelegramUTF16Len, len(utf16.Encode([]rune(tgText))))
	}
	if strings.Contains(tgText, "prod\nspoof") || strings.Contains(tgText, "Weekly\nDigest") || strings.Contains(tgText, "ci\nbot") {
		t.Fatalf("telegram single-line fields retained newlines: %q", tgText)
	}
	if !strings.Contains(tgText, `[Open Release Diff](https://aine.example.com/diff?a=1\)&b=\\2)`) {
		t.Fatalf("telegram link escaping incorrect: %q", tgText)
	}
	// Ensure we never end with an odd trailing backslash right before the footer/newline
	for _, line := range strings.Split(tgText, "\n") {
		trimmed := strings.TrimRight(line, "*")
		backslashes := 0
		for i := len(trimmed) - 1; i >= 0 && trimmed[i] == '\\'; i-- {
			backslashes++
		}
		if backslashes%2 == 1 {
			t.Fatalf("telegram line appears to have dangling escape backslash: %q", line)
		}
	}
}
