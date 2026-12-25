package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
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
		`https://aine\.example\.com/ws/fintech\-k8s?a\=1&b\=2\.0`,
	}
	for _, part := range wantParts {
		if !strings.Contains(txt, part) {
			t.Fatalf("expected telegram text to contain %q, got:\n%s", part, txt)
		}
	}
}
