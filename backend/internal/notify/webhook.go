package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
)

// Options configures webhook delivery safety checks.
type Options struct {
	AllowPrivateNetworks bool
}

// WebhookConfig defines a single notification target in atlas.yaml.
type WebhookConfig struct {
	Name   string   `yaml:"name"`
	Format string   `yaml:"format"` // "generic" | "slack" | "teams" | "telegram"
	URL    string   `yaml:"url"`
	ChatID string   `yaml:"chatId"` // required for Telegram bot API sendMessage
	Events []string `yaml:"events"` // empty = all events ("topology.drift", "draft.status_changed", "draft.commented")
}

// Event represents an operational or collaboration notification emitted by All In Eye.
type Event struct {
	Type        string    `json:"type"`
	WorkspaceID string    `json:"workspaceId"`
	Title       string    `json:"title"`
	Summary     string    `json:"summary"`
	Actor       string    `json:"actor,omitempty"`
	Link        string    `json:"link,omitempty"`
	Timestamp   time.Time `json:"timestamp"`
}

// Dispatcher sends formatted webhook notifications to Slack, MS Teams, Telegram, or generic endpoints.
type Dispatcher struct {
	webhooks []WebhookConfig
	client   *http.Client
}

// NewDispatcher creates a Dispatcher with SSRF protection enabled (private/loopback networks blocked).
func NewDispatcher(webhooks []WebhookConfig) *Dispatcher {
	return NewDispatcherWithOptions(webhooks, Options{AllowPrivateNetworks: false})
}

// NewDispatcherWithOptions creates a Dispatcher configured with explicit network policy options.
func NewDispatcherWithOptions(webhooks []WebhookConfig, opts Options) *Dispatcher {
	client := netguard.NewHTTPClient(
		netguard.Policy{AllowPrivateNetworks: opts.AllowPrivateNetworks},
		netguard.HTTPClientOptions{
			Timeout:             8 * time.Second,
			TLSHandshakeTimeout: 5 * time.Second,
			MaxRedirects:        3,
			AllowedSchemes:      []string{"http", "https"},
		},
	)
	return &Dispatcher{
		webhooks: webhooks,
		client:   client,
	}
}

func validateWebhookURL(u *url.URL) error {
	if u == nil {
		return fmt.Errorf("webhook url is empty")
	}
	_, err := netguard.ValidateTargetURL(u.String(), "http", "https")
	return err
}

func isBlockedIP(ip netip.Addr, allowPrivate bool) bool {
	policy := netguard.Policy{AllowPrivateNetworks: allowPrivate}
	return policy.CheckIP(ip) != nil
}

// Count returns the number of configured webhooks.
func (d *Dispatcher) Count() int {
	if d == nil {
		return 0
	}
	return len(d.webhooks)
}

// DispatchAsync sends ev to all matching webhooks in a background goroutine.
func (d *Dispatcher) DispatchAsync(ev Event) {
	if d == nil || len(d.webhooks) == 0 {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = d.Dispatch(ctx, ev)
	}()
}

// Dispatch synchronously delivers ev to all matching webhooks and returns the first error encountered.
func (d *Dispatcher) Dispatch(ctx context.Context, ev Event) error {
	if d == nil || len(d.webhooks) == 0 {
		return nil
	}
	if ev.Timestamp.IsZero() {
		ev.Timestamp = time.Now().UTC()
	}
	var firstErr error
	for _, wh := range d.webhooks {
		rawURL := strings.TrimSpace(wh.URL)
		if rawURL == "" || !matchesEvent(wh.Events, ev.Type) {
			continue
		}
		parsedURL, err := url.Parse(rawURL)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if err := validateWebhookURL(parsedURL); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		payload, err := BuildPayload(wh, ev)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, parsedURL.String(), bytes.NewReader(payload))
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := d.client.Do(req)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		if resp.StatusCode >= 300 && firstErr == nil {
			firstErr = fmt.Errorf("webhook %s returned HTTP %d", wh.Name, resp.StatusCode)
		}
	}
	return firstErr
}

// BuildPayload serializes an Event into the target webhook format (Slack, MS Teams, Telegram, or Generic JSON).
func BuildPayload(wh WebhookConfig, ev Event) ([]byte, error) {
	format := strings.ToLower(strings.TrimSpace(wh.Format))
	text := formatMarkdownSummary(ev)

	switch format {
	case "slack":
		return json.Marshal(map[string]any{
			"text": text,
		})
	case "teams":
		return json.Marshal(map[string]any{
			"@type":      "MessageCard",
			"@context":   "http://schema.org/extensions",
			"summary":    ev.Title,
			"themeColor": "2563EB",
			"title":      "All In Eye — " + ev.Title,
			"text":       ev.Summary,
		})
	case "telegram":
		return json.Marshal(map[string]any{
			"chat_id":    wh.ChatID,
			"text":       formatTelegramMarkdownV2(ev),
			"parse_mode": "MarkdownV2",
		})
	default:
		return json.Marshal(ev)
	}
}

func escapeTelegramMarkdownV2(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '\\', '_', '*', '[', ']', '(', ')', '~', '`', '>', '#', '+', '-', '=', '|', '{', '}', '.', '!':
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func escapeTelegramCodeSpan(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == '\\' || ch == '`' {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func formatTelegramMarkdownV2(ev Event) string {
	var b strings.Builder
	b.WriteString("*All In Eye — " + escapeTelegramMarkdownV2(ev.Title) + "*\n")
	if ev.Summary != "" {
		b.WriteString(escapeTelegramMarkdownV2(ev.Summary) + "\n")
	}
	if ev.WorkspaceID != "" {
		b.WriteString("Workspace: `" + escapeTelegramCodeSpan(ev.WorkspaceID) + "`")
	}
	if ev.Actor != "" {
		b.WriteString(" · Actor: `" + escapeTelegramCodeSpan(ev.Actor) + "`")
	}
	if ev.Link != "" {
		b.WriteString("\n" + escapeTelegramMarkdownV2(ev.Link))
	}
	return b.String()
}

func formatMarkdownSummary(ev Event) string {
	var b strings.Builder
	b.WriteString("*All In Eye — " + ev.Title + "*\n")
	if ev.Summary != "" {
		b.WriteString(ev.Summary + "\n")
	}
	if ev.WorkspaceID != "" {
		b.WriteString("Workspace: `" + ev.WorkspaceID + "`")
	}
	if ev.Actor != "" {
		b.WriteString(" · Actor: `" + ev.Actor + "`")
	}
	if ev.Link != "" {
		b.WriteString("\n" + ev.Link)
	}
	return b.String()
}

func matchesEvent(allowed []string, evType string) bool {
	if len(allowed) == 0 {
		return true
	}
	for _, a := range allowed {
		if a == "*" || strings.EqualFold(strings.TrimSpace(a), evType) {
			return true
		}
	}
	return false
}
