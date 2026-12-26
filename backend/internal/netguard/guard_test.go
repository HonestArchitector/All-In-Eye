package netguard

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

type stubResolver struct {
	ips []net.IPAddr
	err error
}

func (s stubResolver) LookupIPAddr(_ context.Context, _ string) ([]net.IPAddr, error) {
	return s.ips, s.err
}

func TestParseCIDRs(t *testing.T) {
	prefixes, err := ParseCIDRs([]string{" 10.20.0.0/16 ", "", "192.168.1.5/24"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(prefixes) != 2 {
		t.Fatalf("expected 2 prefixes, got %d", len(prefixes))
	}
	if prefixes[1].String() != "192.168.1.0/24" {
		t.Fatalf("expected masked prefix 192.168.1.0/24, got %s", prefixes[1])
	}
	if _, err := ParseCIDRs([]string{"not-a-cidr"}); err == nil {
		t.Fatalf("expected error for malformed CIDR")
	}
}

func TestPolicyAlwaysBlockedIPs(t *testing.T) {
	alwaysBlocked := []string{
		"0.0.0.0",
		"0.0.0.1",
		"::",
		"255.255.255.255",
		"169.254.169.254",
		"::ffff:169.254.169.254",
		"fe80::1",
		"fd00:ec2::254",
		"100.100.100.200",
		"224.0.0.1",
		"ff02::1",
		"64:ff9b::1",
		"64:ff9b:1::1",
		"2002::1",
		"2001::1",
		"168.63.129.16",
		"198.18.0.1",
		"240.0.0.1",
		"::ffff:0:127.0.0.1",
		"::127.0.0.1",
		"fd00:ec2::254%eth0",
		"::%eth0",
		"64:ff9b::169.254.169.254%eth0",
		"64:ff9b:1::1%eth0",
		"2002:a9fe:a9fe::%eth0",
		"2001::1%eth0",
	}
	allowAllCIDRs, err := ParseCIDRs([]string{
		"0.0.0.0/0",
		"169.254.0.0/16",
		"100.100.100.200/32",
		"fd00:ec2::254/128",
	})
	if err != nil {
		t.Fatalf("parse CIDRs: %v", err)
	}
	policy := Policy{
		AllowPrivateNetworks: true,
		AllowLoopback:        true,
		AllowCGNAT:           true,
		AllowedCIDRs:         allowAllCIDRs,
	}
	for _, raw := range alwaysBlocked {
		t.Run(raw, func(t *testing.T) {
			ip := netip.MustParseAddr(raw)
			err := policy.CheckIP(ip)
			if !errors.Is(err, ErrSSRFBlocked) {
				t.Fatalf("expected %s to be unconditionally blocked, got %v", raw, err)
			}
		})
	}
}

func TestPolicyPrivateAndAllowlist(t *testing.T) {
	defaultPolicy := Policy{AllowPrivateNetworks: false}
	for _, raw := range []string{
		"127.0.0.1",
		"::1",
		"::ffff:127.0.0.1",
		"10.0.0.5",
		"172.16.1.2",
		"192.168.10.20",
		"fc00::1",
		"fd12:3456::1",
		"100.64.0.10",
	} {
		if err := defaultPolicy.CheckIP(netip.MustParseAddr(raw)); !errors.Is(err, ErrSSRFBlocked) {
			t.Fatalf("default policy should block %s, got %v", raw, err)
		}
	}

	if err := defaultPolicy.CheckIP(netip.MustParseAddr("93.184.216.34")); err != nil {
		t.Fatalf("expected public IP allowed, got %v", err)
	}

	// AllowPrivateNetworks alone must NOT implicitly allow loopback or CGNAT.
	privateOnly := Policy{AllowPrivateNetworks: true}
	for _, raw := range []string{"10.0.0.5", "172.16.1.2", "192.168.10.20", "fc00::1"} {
		if err := privateOnly.CheckIP(netip.MustParseAddr(raw)); err != nil {
			t.Fatalf("AllowPrivateNetworks should allow %s, got %v", raw, err)
		}
	}
	for _, raw := range []string{"127.0.0.1", "::1", "::ffff:127.0.0.1", "100.64.0.10"} {
		if err := privateOnly.CheckIP(netip.MustParseAddr(raw)); !errors.Is(err, ErrSSRFBlocked) {
			t.Fatalf("AllowPrivateNetworks alone must block %s, got %v", raw, err)
		}
	}
	if err := (Policy{AllowLoopback: true}).CheckIP(netip.MustParseAddr("127.0.0.1")); err != nil {
		t.Fatalf("AllowLoopback should allow 127.0.0.1, got %v", err)
	}
	if err := (Policy{AllowCGNAT: true}).CheckIP(netip.MustParseAddr("100.64.0.10")); err != nil {
		t.Fatalf("AllowCGNAT should allow 100.64.0.10, got %v", err)
	}

	cidrs, err := ParseCIDRs([]string{"10.20.0.0/16"})
	if err != nil {
		t.Fatalf("parse CIDRs: %v", err)
	}
	scopedPolicy := Policy{AllowedCIDRs: cidrs}
	if err := scopedPolicy.CheckIP(netip.MustParseAddr("10.20.30.40")); err != nil {
		t.Fatalf("expected allowlisted IP allowed, got %v", err)
	}
	if err := scopedPolicy.CheckIP(netip.MustParseAddr("10.21.0.1")); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected non-allowlisted private IP blocked, got %v", err)
	}
}

func TestValidateTargetURL(t *testing.T) {
	blocked := []string{
		"unix:///var/run/docker.sock",
		"file:///etc/passwd",
		"gopher://127.0.0.1:6379/_INFO",
		"ftp://example.com/file",
		"http://example.com/\r\nInjected",
		"javascript://example.com",
	}
	for _, raw := range blocked {
		if _, err := ValidateTargetURL(raw, "http", "https"); !errors.Is(err, ErrSSRFBlocked) {
			t.Fatalf("expected %q to fail with ErrSSRFBlocked, got %v", raw, err)
		}
	}
	if _, err := ValidateTargetURL("http://", "http", "https"); err == nil {
		t.Fatalf("expected empty host error")
	}
	u, err := ValidateTargetURL("https://mq.example.com:15672/api/queues", "http", "https")
	if err != nil || u.Hostname() != "mq.example.com" {
		t.Fatalf("expected valid URL, got u=%v err=%v", u, err)
	}
}

func TestSafeDialerRejectsNetworksPortsAndMixedDNS(t *testing.T) {
	d := &SafeDialer{
		Policy: Policy{AllowPrivateNetworks: false},
		Resolver: stubResolver{
			ips: []net.IPAddr{
				{IP: net.ParseIP("93.184.216.34")},
				{IP: net.ParseIP("169.254.169.254")},
			},
		},
	}

	if _, err := d.DialContext(context.Background(), "unix", "/var/run/docker.sock"); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected unix network blocked, got %v", err)
	}
	if _, err := d.DialContext(context.Background(), "udp", "93.184.216.34:53"); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected udp network blocked, got %v", err)
	}
	if _, err := d.DialContext(context.Background(), "tcp", "93.184.216.34:70000"); err == nil {
		t.Fatalf("expected invalid port error")
	}
	if _, err := d.DialContext(context.Background(), "tcp", "dual.example.com:5432"); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected mixed safe+metadata DNS resolution to fail closed, got %v", err)
	}
	if _, err := d.DialContext(context.Background(), "tcp", "[fd00:ec2::254%eth0]:80"); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected zone-qualified IPv6 metadata literal blocked, got %v", err)
	}
	allowPrivate := &SafeDialer{Policy: Policy{AllowPrivateNetworks: true}}
	if _, err := allowPrivate.DialContext(context.Background(), "tcp", "[::1%eth0]:6379"); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected zone-qualified IPv6 literal rejected even when private allowed, got %v", err)
	}
}

func TestSafeDialerPinsResolvedIP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())

	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr == nil {
			_ = conn.Close()
		}
	}()

	d := &SafeDialer{
		Policy:   Policy{AllowLoopback: true},
		Resolver: stubResolver{ips: []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}},
		Dialer:   &net.Dialer{Timeout: 2 * time.Second},
	}
	conn, err := d.DialContext(context.Background(), "tcp", net.JoinHostPort("internal.local", port))
	if err != nil {
		t.Fatalf("expected pinned dial to succeed, got %v", err)
	}
	_ = conn.Close()
}

func TestNewHTTPClientRedirectAndProxyPolicy(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()

	redir := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer redir.Close()

	noRedirClient := NewHTTPClient(Policy{AllowLoopback: true}, HTTPClientOptions{
		Timeout:      3 * time.Second,
		MaxRedirects: 0,
	})
	tr, ok := noRedirClient.Transport.(*http.Transport)
	if !ok || tr.Proxy != nil {
		t.Fatalf("expected transport.Proxy to be nil")
	}
	resp, err := noRedirClient.Get(redir.URL)
	if err != nil {
		t.Fatalf("unexpected error with MaxRedirects=0: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 not followed, got %d", resp.StatusCode)
	}

	redirClient := NewHTTPClient(Policy{AllowLoopback: true}, HTTPClientOptions{
		Timeout:      3 * time.Second,
		MaxRedirects: 3,
	})
	prevReq, _ := http.NewRequest(http.MethodGet, "https://example.com/a", nil)
	nextReq, _ := http.NewRequest(http.MethodGet, "http://example.com/b", nil)
	if err := redirClient.CheckRedirect(nextReq, []*http.Request{prevReq}); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected https->http downgrade blocked, got %v", err)
	}
	if err := redirClient.CheckRedirect(nextReq, []*http.Request{prevReq, prevReq, prevReq}); err == nil || !strings.Contains(err.Error(), "redirect limit") {
		t.Fatalf("expected redirect limit error, got %v", err)
	}
}
