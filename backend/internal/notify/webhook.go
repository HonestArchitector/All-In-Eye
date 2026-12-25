package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
)

const maxTelegramUTF16Len = 4000

var reScrubURL = regexp.MustCompile(`(?i)https?://[^\s"'()[\]{},;<>]+`)

// Options configures webhook delivery safety checks.
type Options struct {
	AllowPrivateNetworks bool
}

// WebhookConfig defines a single notification target in atlas.yaml.
type WebhookConfig struct {
	Name       string   `yaml:"name"`
	Format     string   `yaml:"format"`     // "generic" | "slack" | "teams" | "telegram"
	URL        string   `yaml:"url"`
	ChatID     string   `yaml:"chatId"`     // required for Telegram bot API sendMessage
	Events     []string `yaml:"events"`     // empty = all events ("topology.drift", "draft.status_changed", "draft.commented")
	Workspaces []string `yaml:"workspaces"` // empty = all workspaces; coarse workspace-level allowlist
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

// MatchingCount returns the number of webhooks with a non-empty URL matching both event type and workspace.
func (d *Dispatcher) MatchingCount(evType, workspaceID string) int {
	if d == nil {
		return 0
	}
	count := 0
	for _, wh := range d.webhooks {
		if strings.TrimSpace(wh.URL) == "" {
			continue
		}
		if matchesEvent(wh.Events, evType) && matchesWorkspace(wh.Workspaces, workspaceID) {
			count++
		}
	}
	return count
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
// Returned errors never expose raw webhook URLs, paths, queries, userinfo, or bot tokens.
func (d *Dispatcher) Dispatch(ctx context.Context, ev Event) error {
	if d == nil || len(d.webhooks) == 0 {
		return nil
	}
	if ev.Timestamp.IsZero() {
		ev.Timestamp = time.Now().UTC()
	}
	var firstErr error
	for idx, wh := range d.webhooks {
		rawURL := strings.TrimSpace(wh.URL)
		if rawURL == "" || !matchesEvent(wh.Events, ev.Type) || !matchesWorkspace(wh.Workspaces, ev.WorkspaceID) {
			continue
		}
		label := webhookLabel(wh, idx)
		parsedURL, err := url.Parse(rawURL)
		if err != nil {
			if firstErr == nil {
				firstErr = sanitizeDispatchError(label, rawURL, err)
			}
			continue
		}
		if err := validateWebhookURL(parsedURL); err != nil {
			if firstErr == nil {
				firstErr = sanitizeDispatchError(label, rawURL, err)
			}
			continue
		}
		payload, err := BuildPayload(wh, ev)
		if err != nil {
			if firstErr == nil {
				firstErr = sanitizeDispatchError(label, rawURL, err)
			}
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, parsedURL.String(), bytes.NewReader(payload))
		if err != nil {
			if firstErr == nil {
				firstErr = sanitizeDispatchError(label, rawURL, err)
			}
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := d.client.Do(req)
		if err != nil {
			if firstErr == nil {
				firstErr = sanitizeDispatchError(label, rawURL, err)
			}
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		if resp.StatusCode >= 300 && firstErr == nil {
			firstErr = fmt.Errorf("webhook %s: returned HTTP %d", label, resp.StatusCode)
		}
	}
	return firstErr
}

func webhookLabel(wh WebhookConfig, idx int) string {
	name := sanitizeSingleLine(wh.Name)
	if name != "" {
		return strconv.Quote(name)
	}
	return "#" + strconv.Itoa(idx+1)
}

func sanitizeDispatchError(label, rawURL string, err error) error {
	if err == nil {
		return nil
	}
	for {
		var urlErr *url.Error
		if !errors.As(err, &urlErr) || urlErr.Err == nil || urlErr.Err == err {
			break
		}
		err = urlErr.Err
	}
	var blockedErr *netguard.BlockedError
	if errors.As(err, &blockedErr) {
		return fmt.Errorf("webhook %s: blocked by SSRF guard: %s", label, blockedErr.Reason)
	}
	reason := sanitizeSingleLine(err.Error())
	if rawURL != "" && strings.Contains(reason, rawURL) {
		reason = strings.ReplaceAll(reason, rawURL, "[redacted-url]")
	}
	if u, parseErr := url.Parse(rawURL); parseErr == nil {
		if u.Path != "" && u.Path != "/" && strings.Contains(reason, u.Path) {
			reason = strings.ReplaceAll(reason, u.Path, "[redacted-path]")
		}
		if u.RawQuery != "" && strings.Contains(reason, u.RawQuery) {
			reason = strings.ReplaceAll(reason, u.RawQuery, "[redacted-query]")
		}
		if u.User != nil {
			user := u.User.Username()
			if pass, ok := u.User.Password(); ok && pass != "" {
				reason = strings.ReplaceAll(reason, pass, "[redacted]")
			}
			if user != "" && strings.Contains(reason, user) {
				reason = strings.ReplaceAll(reason, user, "[redacted]")
			}
		}
	}
	reason = scrubURLsFromText(reason)
	if reason == "" {
		reason = "request failed"
	}
	return fmt.Errorf("webhook %s: request failed: %s", label, reason)
}

func scrubURLsFromText(s string) string {
	return reScrubURL.ReplaceAllStringFunc(s, func(match string) string {
		if u, err := url.Parse(match); err == nil && u.Hostname() != "" {
			return u.Scheme + "://" + u.Hostname()
		}
		return "[redacted-url]"
	})
}

// BuildPayload serializes an Event into the target webhook format (Slack, MS Teams, Telegram, or Generic JSON).
func BuildPayload(wh WebhookConfig, ev Event) ([]byte, error) {
	format := strings.ToLower(strings.TrimSpace(wh.Format))

	switch format {
	case "slack":
		return json.Marshal(map[string]any{
			"text": formatMarkdownSummary(ev),
		})
	case "teams":
		safeTitle := escapeTeamsText(sanitizeSingleLine(ev.Title))
		safeSummary := escapeTeamsText(sanitizeMultiline(ev.Summary))
		safeWorkspace := escapeTeamsText(sanitizeSingleLine(ev.WorkspaceID))
		safeActor := escapeTeamsText(sanitizeSingleLine(ev.Actor))
		safeLink := sanitizeEventLink(ev.Link)

		var textBuilder strings.Builder
		if safeSummary != "" {
			textBuilder.WriteString(safeSummary)
		}
		if safeWorkspace != "" {
			if textBuilder.Len() > 0 {
				textBuilder.WriteString("\n\n")
			}
			textBuilder.WriteString("Workspace: " + safeWorkspace)
		}
		if safeActor != "" {
			if safeWorkspace != "" {
				textBuilder.WriteString(" · ")
			} else if textBuilder.Len() > 0 {
				textBuilder.WriteString("\n\n")
			}
			textBuilder.WriteString("Actor: " + safeActor)
		}

		card := map[string]any{
			"@type":      "MessageCard",
			"@context":   "http://schema.org/extensions",
			"summary":    safeTitle,
			"themeColor": "2563EB",
			"title":      "All In Eye — " + safeTitle,
			"text":       textBuilder.String(),
		}
		if safeLink != "" {
			card["potentialAction"] = []map[string]any{
				{
					"@type": "OpenUri",
					"name":  "Open Release Diff",
					"targets": []map[string]string{
						{
							"os":  "default",
							"uri": safeLink,
						},
					},
				},
			}
		}
		return json.Marshal(card)
	case "telegram":
		return json.Marshal(map[string]any{
			"chat_id":    wh.ChatID,
			"text":       formatTelegramMarkdownV2(ev),
			"parse_mode": "MarkdownV2",
		})
	default:
		sanitized := ev
		sanitized.Title = sanitizeSingleLine(ev.Title)
		sanitized.WorkspaceID = sanitizeSingleLine(ev.WorkspaceID)
		sanitized.Actor = sanitizeSingleLine(ev.Actor)
		sanitized.Link = sanitizeEventLink(ev.Link)
		return json.Marshal(sanitized)
	}
}

func sanitizeSingleLine(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	lastSpace := false
	for _, r := range s {
		switch {
		case r == '\r' || r == '\n' || r == '\t':
			if !lastSpace && b.Len() > 0 {
				b.WriteByte(' ')
				lastSpace = true
			}
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
			lastSpace = unicode.IsSpace(r)
		}
	}
	return strings.TrimSpace(b.String())
}

func sanitizeMultiline(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\n':
			b.WriteByte('\n')
		case r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

func sanitizeEventLink(raw string) string {
	link := strings.TrimSpace(raw)
	if link == "" {
		return ""
	}
	for i := 0; i < len(link); i++ {
		ch := link[i]
		if ch < 0x20 || ch == 0x7f || ch == ' ' || ch == '<' || ch == '>' || ch == '|' {
			return ""
		}
	}
	u, err := url.Parse(link)
	if err != nil {
		return ""
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	if u.Opaque != "" || u.User != nil || u.Hostname() == "" {
		return ""
	}
	return link
}

func escapeSlackText(s string) string {
	r := strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
	)
	return r.Replace(s)
}

func escapeTeamsText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '[', ']', '(', ')', '`', '*', '_', '!', '\\':
			b.WriteByte('\\')
			b.WriteByte(ch)
		default:
			b.WriteByte(ch)
		}
	}
	return b.String()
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
	clean := sanitizeSingleLine(s)
	var b strings.Builder
	b.Grow(len(clean))
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		if ch == '\\' || ch == '`' {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func escapeTelegramLinkURL(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == '\\' || ch == ')' {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		l := utf16.RuneLen(r)
		if l < 0 {
			l = 1
		}
		n += l
	}
	return n
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-3]) + "..."
}

func renderTelegramMarkdownV2(title, summary, workspaceID, actor, safeLink string) string {
	var b strings.Builder
	b.WriteString("*All In Eye — " + escapeTelegramMarkdownV2(title) + "*\n")
	if summary != "" {
		b.WriteString(escapeTelegramMarkdownV2(summary) + "\n")
	}
	if workspaceID != "" {
		b.WriteString("Workspace: `" + escapeTelegramCodeSpan(workspaceID) + "`")
	}
	if actor != "" {
		if workspaceID != "" {
			b.WriteString(" · Actor: `" + escapeTelegramCodeSpan(actor) + "`")
		} else {
			b.WriteString("Actor: `" + escapeTelegramCodeSpan(actor) + "`")
		}
	}
	if safeLink != "" {
		b.WriteString("\n[Open Release Diff](" + escapeTelegramLinkURL(safeLink) + ")")
	}
	return b.String()
}

func formatTelegramMarkdownV2(ev Event) string {
	title := sanitizeSingleLine(ev.Title)
	summary := sanitizeMultiline(ev.Summary)
	workspaceID := sanitizeSingleLine(ev.WorkspaceID)
	actor := sanitizeSingleLine(ev.Actor)
	safeLink := sanitizeEventLink(ev.Link)

	full := renderTelegramMarkdownV2(title, summary, workspaceID, actor, safeLink)
	if utf16Len(full) <= maxTelegramUTF16Len {
		return full
	}

	// First try truncating summary at rune boundary before escaping.
	if summary != "" {
		summaryRunes := []rune(summary)
		lo, hi := 0, len(summaryRunes)
		best := ""
		for lo <= hi {
			mid := (lo + hi) / 2
			candidate := truncateRunes(string(summaryRunes), mid)
			rendered := renderTelegramMarkdownV2(title, candidate, workspaceID, actor, safeLink)
			if utf16Len(rendered) <= maxTelegramUTF16Len {
				best = rendered
				lo = mid + 1
			} else {
				hi = mid - 1
			}
		}
		if best != "" {
			return best
		}
	}

	// Fallback: truncate metadata/title before escaping if header/footer alone exceeded limit.
	summary = ""
	if utf16Len(renderTelegramMarkdownV2(title, "", workspaceID, actor, safeLink)) > maxTelegramUTF16Len {
		actor = ""
	}
	if utf16Len(renderTelegramMarkdownV2(title, "", workspaceID, actor, safeLink)) > maxTelegramUTF16Len {
		workspaceID = truncateRunes(workspaceID, 64)
	}
	if utf16Len(renderTelegramMarkdownV2(title, "", workspaceID, actor, safeLink)) > maxTelegramUTF16Len {
		titleRunes := utf8.RuneCountInString(title)
		lo, hi := 0, titleRunes
		best := ""
		for lo <= hi {
			mid := (lo + hi) / 2
			rendered := renderTelegramMarkdownV2(truncateRunes(title, mid), "", workspaceID, actor, safeLink)
			if utf16Len(rendered) <= maxTelegramUTF16Len {
				best = rendered
				lo = mid + 1
			} else {
				hi = mid - 1
			}
		}
		if best != "" {
			return best
		}
	}
	// Last resort: drop link if link alone exceeds the cap.
	rendered := renderTelegramMarkdownV2(truncateRunes(title, 128), "", workspaceID, actor, "")
	if utf16Len(rendered) <= maxTelegramUTF16Len {
		return rendered
	}
	return renderTelegramMarkdownV2(truncateRunes(title, 64), "", "", "", "")
}

func formatMarkdownSummary(ev Event) string {
	title := escapeSlackText(sanitizeSingleLine(ev.Title))
	summary := escapeSlackText(sanitizeMultiline(ev.Summary))
	workspaceID := strings.ReplaceAll(escapeSlackText(sanitizeSingleLine(ev.WorkspaceID)), "`", "")
	actor := strings.ReplaceAll(escapeSlackText(sanitizeSingleLine(ev.Actor)), "`", "")
	safeLink := sanitizeEventLink(ev.Link)

	var b strings.Builder
	b.WriteString("*All In Eye — " + title + "*\n")
	if summary != "" {
		b.WriteString(summary + "\n")
	}
	if workspaceID != "" {
		b.WriteString("Workspace: `" + workspaceID + "`")
	}
	if actor != "" {
		if workspaceID != "" {
			b.WriteString(" · Actor: `" + actor + "`")
		} else {
			b.WriteString("Actor: `" + actor + "`")
		}
	}
	if safeLink != "" {
		slackLink := strings.ReplaceAll(safeLink, "&", "&amp;")
		b.WriteString("\n<" + slackLink + "|Open Release Diff>")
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

func matchesWorkspace(allowed []string, workspaceID string) bool {
	if len(allowed) == 0 {
		return true
	}
	target := strings.TrimSpace(workspaceID)
	for _, a := range allowed {
		if strings.EqualFold(strings.TrimSpace(a), target) {
			return true
		}
	}
	return false
}
