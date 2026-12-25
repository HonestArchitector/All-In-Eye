package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

var (
	cgnatPrefix      = netip.MustParsePrefix("100.64.0.0/10")
	thisNetPrefix    = netip.MustParsePrefix("0.0.0.0/8")
	broadcastPrefix  = netip.MustParsePrefix("255.255.255.255/32")
	nat64Prefix      = netip.MustParsePrefix("64:ff9b::/96")
	sixToFourPrefix  = netip.MustParsePrefix("2002::/16")
	teredoPrefix     = netip.MustParsePrefix("2001::/32")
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
	baseDialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		Proxy: nil, // prevent ambient HTTP_PROXY/HTTPS_PROXY from bypassing SSRF IP checks
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return safeDialContext(ctx, baseDialer, network, addr, opts.AllowPrivateNetworks)
		},
		TLSHandshakeTimeout: 5 * time.Second,
	}
	client := &http.Client{
		Timeout:   8 * time.Second,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return fmt.Errorf("webhook redirect limit exceeded")
			}
			if err := validateWebhookURL(req.URL); err != nil {
				return err
			}
			if len(via) > 0 && strings.EqualFold(via[len(via)-1].URL.Scheme, "https") && strings.EqualFold(req.URL.Scheme, "http") {
				return fmt.Errorf("webhook redirect from https to http is not allowed")
			}
			return nil
		},
	}
	return &Dispatcher{
		webhooks: webhooks,
		client:   client,
	}
}

func validateWebhookURL(u *url.URL) error {
	if u == nil {
		return fmt.Errorf("webhook url is empty")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return fmt.Errorf("webhook url scheme %q is not allowed (only http/https)", u.Scheme)
	}
	if strings.TrimSpace(u.Host) == "" {
		return fmt.Errorf("webhook url host is required")
	}
	return nil
}

func isBlockedIP(ip netip.Addr, allowPrivate bool) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	if thisNetPrefix.Contains(ip) || broadcastPrefix.Contains(ip) || nat64Prefix.Contains(ip) || sixToFourPrefix.Contains(ip) || teredoPrefix.Contains(ip) {
		return true
	}
	if !allowPrivate {
		if ip.IsLoopback() || ip.IsPrivate() || cgnatPrefix.Contains(ip) {
			return true
		}
	}
	return false
}

func safeDialContext(ctx context.Context, baseDialer *net.Dialer, network, addr string, allowPrivate bool) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("invalid webhook target address %q: %w", addr, err)
	}
	host = strings.TrimSpace(host)
	if ip, err := netip.ParseAddr(host); err == nil {
		if isBlockedIP(ip, allowPrivate) {
			return nil, fmt.Errorf("webhook target IP %s is blocked", ip.Unmap())
		}
		return baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
	}

	resolved, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, fmt.Errorf("resolve webhook host %q: %w", host, err)
	}
	if len(resolved) == 0 {
		return nil, fmt.Errorf("webhook host %q resolved to no addresses", host)
	}
	var dialIP netip.Addr
	for _, r := range resolved {
		ip, ok := netip.AddrFromSlice(r.IP)
		if !ok || isBlockedIP(ip, allowPrivate) {
			return nil, fmt.Errorf("webhook host %q resolved to blocked IP %s", host, r.IP)
		}
		if !dialIP.IsValid() {
			dialIP = ip.Unmap()
		}
	}
	// Dial the validated literal IP directly to prevent DNS rebinding between check and connect.
	return baseDialer.DialContext(ctx, network, net.JoinHostPort(dialIP.String(), port))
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
			"text":       text,
			"parse_mode": "Markdown",
		})
	default:
		return json.Marshal(ev)
	}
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
