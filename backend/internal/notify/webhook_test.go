package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

	d := NewDispatcher([]WebhookConfig{
		{Name: "slack-ops", Format: "slack", URL: srv.URL, Events: []string{"topology.drift"}},
		{Name: "teams-arch", Format: "teams", URL: srv.URL, Events: []string{"topology.drift"}},
		{Name: "tg-bot", Format: "telegram", URL: srv.URL, ChatID: "-100123", Events: []string{"topology.drift"}},
		{Name: "ignored-hook", Format: "generic", URL: srv.URL, Events: []string{"draft.commented"}},
	})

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
