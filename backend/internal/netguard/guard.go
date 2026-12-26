package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// ErrSSRFBlocked is returned (wrapped in *BlockedError) whenever a target host, IP,
// scheme, or network violates the SSRF guard policy.
var ErrSSRFBlocked = errors.New("ssrf target blocked")

// BlockedError wraps ErrSSRFBlocked with a human-readable reason and sanitized target label.
type BlockedError struct {
	Target string
	Reason string
}

func (e *BlockedError) Error() string {
	if e.Target != "" {
		return fmt.Sprintf("target %q blocked by SSRF guard: %s", e.Target, e.Reason)
	}
	return fmt.Sprintf("target blocked by SSRF guard: %s", e.Reason)
}

func (e *BlockedError) Unwrap() error {
	return ErrSSRFBlocked
}

var (
	thisNetPrefix        = netip.MustParsePrefix("0.0.0.0/8")
	broadcastPrefix      = netip.MustParsePrefix("255.255.255.255/32")
	cgnatPrefix          = netip.MustParsePrefix("100.64.0.0/10")
	azureWireServerPref  = netip.MustParsePrefix("168.63.129.16/32")
	benchmarkPrefix      = netip.MustParsePrefix("198.18.0.0/15")
	classEReservedPrefix = netip.MustParsePrefix("240.0.0.0/4")
	awsIPv6MetaPrefix    = netip.MustParsePrefix("fd00:ec2::254/128")
	alibabaMetaPrefix    = netip.MustParsePrefix("100.100.100.200/32")
	nat64Prefix          = netip.MustParsePrefix("64:ff9b::/96")
	nat64LocalPrefix     = netip.MustParsePrefix("64:ff9b:1::/48")
	ipv4TranslatedPrefix = netip.MustParsePrefix("::ffff:0:0:0/96")
	ipv4CompatiblePrefix = netip.MustParsePrefix("::/96")
	sixToFourPrefix      = netip.MustParsePrefix("2002::/16")
	teredoPrefix         = netip.MustParsePrefix("2001::/32")
)

// Policy defines outbound network access rules enforced by SafeDialer and NewHTTPClient.
// Always-blocked ranges (link-local, cloud metadata, multicast, unspecified, transition prefixes)
// are rejected unconditionally even when AllowPrivateNetworks/AllowLoopback/AllowCGNAT are true or listed in AllowedCIDRs.
type Policy struct {
	AllowPrivateNetworks bool
	AllowLoopback        bool
	AllowCGNAT           bool
	AllowedCIDRs         []netip.Prefix
}

// ParseCIDRs parses a slice of CIDR strings into canonical masked netip.Prefix values.
// Empty entries are ignored.
func ParseCIDRs(raw []string) ([]netip.Prefix, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	out := make([]netip.Prefix, 0, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		p, err := netip.ParsePrefix(trimmed)
		if err != nil {
			return nil, fmt.Errorf("invalid CIDR %q: %w", trimmed, err)
		}
		out = append(out, p.Masked())
	}
	return out, nil
}

// isAlwaysBlockedIP reports whether ip must never be dialed regardless of policy allowlists.
func isAlwaysBlockedIP(ip netip.Addr) bool {
	ip = ip.Unmap().WithZone("")
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	if thisNetPrefix.Contains(ip) ||
		broadcastPrefix.Contains(ip) ||
		azureWireServerPref.Contains(ip) ||
		benchmarkPrefix.Contains(ip) ||
		classEReservedPrefix.Contains(ip) ||
		awsIPv6MetaPrefix.Contains(ip) ||
		alibabaMetaPrefix.Contains(ip) ||
		nat64Prefix.Contains(ip) ||
		nat64LocalPrefix.Contains(ip) ||
		ipv4TranslatedPrefix.Contains(ip) ||
		(!ip.IsLoopback() && ipv4CompatiblePrefix.Contains(ip)) ||
		sixToFourPrefix.Contains(ip) ||
		teredoPrefix.Contains(ip) {
		return true
	}
	return false
}

// CheckIP validates a single IP address against the SSRF guard policy.
func (p Policy) CheckIP(ip netip.Addr) error {
	ip = ip.Unmap().WithZone("")
	if isAlwaysBlockedIP(ip) {
		return &BlockedError{
			Target: ip.String(),
			Reason: "special, link-local, metadata, or transition address is unconditionally blocked",
		}
	}
	if ip.IsLoopback() {
		if p.AllowLoopback || p.allowsCIDR(ip) {
			return nil
		}
		return &BlockedError{
			Target: ip.String(),
			Reason: "loopback address is blocked by policy",
		}
	}
	if cgnatPrefix.Contains(ip) {
		if p.AllowCGNAT || p.allowsCIDR(ip) {
			return nil
		}
		return &BlockedError{
			Target: ip.String(),
			Reason: "CGNAT address is blocked by policy",
		}
	}
	if ip.IsPrivate() {
		if p.AllowPrivateNetworks || p.allowsCIDR(ip) {
			return nil
		}
		return &BlockedError{
			Target: ip.String(),
			Reason: "private address is blocked by policy",
		}
	}
	return nil
}

func (p Policy) allowsCIDR(ip netip.Addr) bool {
	for _, prefix := range p.AllowedCIDRs {
		if prefix.Contains(ip) {
			return true
		}
	}
	return false
}

// ValidateTargetURL checks that rawURL contains no control characters, uses an allowed scheme,
// and specifies a non-empty host.
func ValidateTargetURL(rawURL string, allowedSchemes ...string) (*url.URL, error) {
	if hasControlChar(rawURL) {
		return nil, &BlockedError{Reason: "URL contains control characters"}
	}
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("target URL is empty")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	switch scheme {
	case "unix", "file", "gopher", "ftp":
		return nil, &BlockedError{
			Target: scheme + "://",
			Reason: fmt.Sprintf("scheme %q is not allowed", scheme),
		}
	}
	if scheme == "" {
		return nil, fmt.Errorf("target URL scheme is required")
	}
	if len(allowedSchemes) > 0 {
		ok := false
		for _, s := range allowedSchemes {
			if strings.EqualFold(strings.TrimSpace(s), scheme) {
				ok = true
				break
			}
		}
		if !ok {
			return nil, &BlockedError{
				Target: scheme + "://",
				Reason: fmt.Sprintf("scheme %q is not allowed", scheme),
			}
		}
	}
	if strings.TrimSpace(u.Hostname()) == "" {
		return nil, fmt.Errorf("target URL host is required")
	}
	return u, nil
}

// HostResolver abstracts DNS lookups for SafeDialer so tests can inject deterministic results.
type HostResolver interface {
	LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
}

// SafeDialer validates network type, port, and every resolved IP before dialing the literal IP
// directly to prevent DNS rebinding (TOCTOU) attacks.
type SafeDialer struct {
	Policy   Policy
	Dialer   *net.Dialer
	Resolver HostResolver
}

// DialContext enforces TCP-only dialing, validates host/port, checks all resolved IPs against Policy,
// and connects directly to the first validated literal IP.
func (d *SafeDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	switch network {
	case "tcp", "tcp4", "tcp6":
	default:
		return nil, &BlockedError{
			Target: network,
			Reason: fmt.Sprintf("network %q is not allowed (only tcp, tcp4, tcp6)", network),
		}
	}
	if hasControlChar(addr) {
		return nil, &BlockedError{Reason: "target address contains control characters"}
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("invalid target address %q: %w", addr, err)
	}
	host = strings.TrimSpace(host)
	if host == "" {
		return nil, fmt.Errorf("target host is empty")
	}
	if strings.HasPrefix(host, "/") || strings.Contains(host, "://") {
		return nil, &BlockedError{
			Target: host,
			Reason: "non-TCP target host is not allowed",
		}
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid target port %q (must be 1..65535)", portStr)
	}

	dialer := d.Dialer
	if dialer == nil {
		dialer = &net.Dialer{Timeout: 3 * time.Second}
	}

	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Zone() != "" {
			return nil, &BlockedError{
				Target: host,
				Reason: "IPv6 zone-qualified literals are not allowed",
			}
		}
		unmapped := ip.Unmap().WithZone("")
		if err := d.Policy.CheckIP(unmapped); err != nil {
			return nil, err
		}
		return dialer.DialContext(ctx, network, net.JoinHostPort(unmapped.String(), portStr))
	}

	resolver := d.Resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	resolved, err := resolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, fmt.Errorf("resolve host %q: %w", host, err)
	}
	if len(resolved) == 0 {
		return nil, fmt.Errorf("host %q resolved to no addresses", host)
	}

	var dialIP netip.Addr
	for _, r := range resolved {
		ip, ok := netip.AddrFromSlice(r.IP)
		if !ok {
			return nil, &BlockedError{
				Target: host,
				Reason: fmt.Sprintf("resolved to invalid IP %v", r.IP),
			}
		}
		unmapped := ip.Unmap().WithZone("")
		if err := d.Policy.CheckIP(unmapped); err != nil {
			return nil, &BlockedError{
				Target: host,
				Reason: fmt.Sprintf("resolved to blocked IP %s: %v", unmapped, err),
			}
		}
		if !dialIP.IsValid() {
			dialIP = unmapped
		}
	}

	return dialer.DialContext(ctx, network, net.JoinHostPort(dialIP.String(), portStr))
}

// HTTPClientOptions configures an SSRF-guarded *http.Client.
type HTTPClientOptions struct {
	Timeout             time.Duration
	TLSHandshakeTimeout time.Duration
	MaxRedirects        int
	AllowedSchemes      []string
}

// NewHTTPClient returns an *http.Client with ambient proxy disabled, SafeDialer wired in,
// conservative TLS handshake timeout, and strict redirect validation.
func NewHTTPClient(policy Policy, opts HTTPClientOptions) *http.Client {
	tlsTimeout := opts.TLSHandshakeTimeout
	if tlsTimeout <= 0 {
		tlsTimeout = 3 * time.Second
	}
	dialTimeout := opts.Timeout
	if dialTimeout <= 0 || dialTimeout > 5*time.Second {
		dialTimeout = 5 * time.Second
	}
	schemes := opts.AllowedSchemes
	if len(schemes) == 0 {
		schemes = []string{"http", "https"}
	}

	safeDialer := &SafeDialer{
		Policy: policy,
		Dialer: &net.Dialer{Timeout: dialTimeout},
	}
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         safeDialer.DialContext,
		TLSHandshakeTimeout: tlsTimeout,
	}

	client := &http.Client{
		Timeout:   opts.Timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if opts.MaxRedirects <= 0 {
				return http.ErrUseLastResponse
			}
			if len(via) >= opts.MaxRedirects {
				return fmt.Errorf("redirect limit exceeded (%d)", opts.MaxRedirects)
			}
			if _, err := ValidateTargetURL(req.URL.String(), schemes...); err != nil {
				return err
			}
			if len(via) > 0 &&
				strings.EqualFold(via[len(via)-1].URL.Scheme, "https") &&
				strings.EqualFold(req.URL.Scheme, "http") {
				return &BlockedError{
					Target: req.URL.Scheme + "://",
					Reason: "redirect from https to http is not allowed",
				}
			}
			return nil
		},
	}
	return client
}

func hasControlChar(s string) bool {
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}
