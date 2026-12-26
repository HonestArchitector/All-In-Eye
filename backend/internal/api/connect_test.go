package api

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
)

func startTestRedisServer(t *testing.T, keyspace string) (string, int, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				br := bufio.NewReader(c)
				for {
					line, err := br.ReadString('\n')
					if err != nil {
						return
					}
					if !strings.HasPrefix(line, "*") {
						return
					}
					n, err := strconv.Atoi(strings.TrimSpace(line[1:]))
					if err != nil {
						return
					}
					args := make([]string, 0, n)
					for i := 0; i < n; i++ {
						hdr, err := br.ReadString('\n')
						if err != nil {
							return
						}
						length, err := strconv.Atoi(strings.TrimSpace(hdr[1:]))
						if err != nil {
							return
						}
						buf := make([]byte, length+2)
						if _, err := io.ReadFull(br, buf); err != nil {
							return
						}
						args = append(args, string(buf[:length]))
					}
					if len(args) == 0 {
						continue
					}
					switch strings.ToUpper(args[0]) {
					case "AUTH":
						_, _ = io.WriteString(c, "+OK\r\n")
					case "PING":
						_, _ = io.WriteString(c, "+PONG\r\n")
					case "INFO":
						_, _ = fmt.Fprintf(c, "$%d\r\n%s\r\n", len(keyspace), keyspace)
					}
				}
			}(conn)
		}
	}()
	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	return host, port, func() {
		_ = ln.Close()
		<-done
	}
}

func TestConnectRBACAndKillSwitch(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer", Token: "viewer-tok", Role: "viewer"},
			{Name: "editor", Token: "editor-tok", Role: "editor"},
			{Name: "admin", Token: "admin-tok", Role: "admin"},
		},
	}))

	// Viewer and Editor must be rejected on all connect endpoints.
	for _, tok := range []string{"viewer-tok", "editor-tok"} {
		for _, path := range []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/api/connect/targets"},
			{http.MethodPost, "/api/connect/probe"},
			{http.MethodPost, "/api/connect/targets"},
		} {
			req := httptest.NewRequest(path.method, path.path, strings.NewReader(`{"kind":"redis","host":"example.com","port":6379}`))
			req.Header.Set("Authorization", "Bearer "+tok)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s %s with %s: expected 403, got %d", path.method, path.path, tok, rec.Code)
			}
		}
	}

	// Admin kill switch disabled returns 403.
	opts := defaultConnectOptions()
	opts.Enabled = false
	srv.SetConnectOptions(opts)
	req := httptest.NewRequest(http.MethodPost, "/api/connect/probe", strings.NewReader(`{"kind":"redis","host":"example.com","port":6379}`))
	req.Header.Set("Authorization", "Bearer admin-tok")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when connect disabled, got %d", rec.Code)
	}
}

func TestConnectProbeBlocksSSRFByDefault(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	cases := []struct {
		name string
		body string
	}{
		{"metadata_ipv4", `{"kind":"rabbitmq","managementUrl":"http://169.254.169.254:15672"}`},
		{"loopback_redis", `{"kind":"redis","host":"127.0.0.1","port":6379}`},
		{"unix_socket", `{"kind":"rabbitmq","managementUrl":"unix:///var/run/docker.sock"}`},
		{"file_scheme", `{"kind":"rabbitmq","managementUrl":"file:///etc/passwd"}`},
		{"unix_host_pg", `{"kind":"postgres","host":"unix:///var/run/postgresql","database":"app","username":"ro"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/connect/probe", strings.NewReader(tc.body))
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("expected HTTP 200 with structured probe response, got %d: %s", rec.Code, rec.Body.String())
			}
			var resp connectProbeResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if resp.Ok || !resp.BlockedBySSRF {
				t.Fatalf("expected ok=false, blockedBySSRF=true, got %+v", resp)
			}
		})
	}
}

func TestConnectAttachRejectsMetadataEvenWhenPrivateAllowed(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	box, _ := netguard.NewSecretBox("test-key", false)
	srv.SetConnectOptions(ConnectOptions{
		Enabled:                true,
		Policy:                 netguard.Policy{AllowPrivateNetworks: true},
		ProbeTimeout:           2 * time.Second,
		MaxTargetsPerWorkspace: 5,
		SecretBox:              box,
	})

	body := `{"kind":"rabbitmq","managementUrl":"http://169.254.169.254:15672","password":"should-not-leak"}`
	req := httptest.NewRequest(http.MethodPost, "/api/connect/targets", strings.NewReader(body))
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for metadata attach, got %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "should-not-leak") {
		t.Fatalf("response leaked password: %s", rec.Body.String())
	}
}

func TestConnectProbeAttachSyncDeleteRedisEndToEnd(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	host, port, stop := startTestRedisServer(t, "# Keyspace\r\ndb0:keys=10,expires=0\r\ndb1:keys=3,expires=0\r\n")
	defer stop()

	box, err := netguard.NewSecretBox("integration-secret-key", false)
	if err != nil {
		t.Fatalf("SecretBox: %v", err)
	}
	srv.SetConnectOptions(ConnectOptions{
		Enabled:                true,
		Policy:                 netguard.Policy{AllowPrivateNetworks: true, AllowLoopback: true},
		ProbeTimeout:           2 * time.Second,
		MaxTargetsPerWorkspace: 25,
		SecretBox:              box,
	})

	payload := map[string]any{
		"name":     "Local Redis",
		"kind":     "redis",
		"host":     host,
		"port":     port,
		"password": "my-ultra-secret-redis-pass",
	}
	raw, _ := json.Marshal(payload)

	// 1. Live Probe
	probeReq := httptest.NewRequest(http.MethodPost, "/api/connect/probe", bytes.NewReader(raw))
	probeRec := httptest.NewRecorder()
	srv.ServeHTTP(probeRec, probeReq)
	if probeRec.Code != http.StatusOK {
		t.Fatalf("probe status = %d, body = %s", probeRec.Code, probeRec.Body.String())
	}
	var probeResp connectProbeResponse
	if err := json.Unmarshal(probeRec.Body.Bytes(), &probeResp); err != nil {
		t.Fatalf("decode probe: %v", err)
	}
	if !probeResp.Ok || probeResp.DiscoveredResources != 2 {
		t.Fatalf("unexpected probe response: %+v", probeResp)
	}

	// 2. Attach
	attachReq := httptest.NewRequest(http.MethodPost, "/api/connect/targets", bytes.NewReader(raw))
	attachRec := httptest.NewRecorder()
	srv.ServeHTTP(attachRec, attachReq)
	if attachRec.Code != http.StatusCreated {
		t.Fatalf("attach status = %d, body = %s", attachRec.Code, attachRec.Body.String())
	}
	if strings.Contains(attachRec.Body.String(), "my-ultra-secret-redis-pass") {
		t.Fatalf("attach response leaked password")
	}
	var attachResp struct {
		Target   domain.ScrapeTarget `json:"target"`
		Topology domain.Topology     `json:"topology"`
	}
	if err := json.Unmarshal(attachRec.Body.Bytes(), &attachResp); err != nil {
		t.Fatalf("decode attach: %v", err)
	}
	if !attachResp.Target.HasSecret || attachResp.Target.DiscoveredResources != 2 {
		t.Fatalf("unexpected attached target: %+v", attachResp.Target)
	}
	if len(attachResp.Topology.Containers) != 1 || attachResp.Topology.Containers[0].Kind != domain.ContainerRedis {
		t.Fatalf("expected redis container in topology, got %+v", attachResp.Topology.Containers)
	}

	// 3. List targets (secret stripped)
	listReq := httptest.NewRequest(http.MethodGet, "/api/connect/targets", nil)
	listRec := httptest.NewRecorder()
	srv.ServeHTTP(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status = %d", listRec.Code)
	}
	if strings.Contains(listRec.Body.String(), "my-ultra-secret-redis-pass") || strings.Contains(listRec.Body.String(), "enc:v1:") {
		t.Fatalf("list response leaked secret material")
	}

	// 4. Sync target
	syncReq := httptest.NewRequest(http.MethodPost, "/api/connect/targets/"+attachResp.Target.ID+"/sync", nil)
	syncRec := httptest.NewRecorder()
	srv.ServeHTTP(syncRec, syncReq)
	if syncRec.Code != http.StatusOK {
		t.Fatalf("sync status = %d, body = %s", syncRec.Code, syncRec.Body.String())
	}

	// 5. Scrape status includes dynamic target
	stReq := httptest.NewRequest(http.MethodGet, "/api/scrape/status", nil)
	stRec := httptest.NewRecorder()
	srv.ServeHTTP(stRec, stReq)
	if stRec.Code != http.StatusOK || !strings.Contains(stRec.Body.String(), "Local Redis") {
		t.Fatalf("expected dynamic target in /api/scrape/status, got %d: %s", stRec.Code, stRec.Body.String())
	}

	// 6. Delete target
	delReq := httptest.NewRequest(http.MethodDelete, "/api/connect/targets/"+attachResp.Target.ID, nil)
	delRec := httptest.NewRecorder()
	srv.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete status = %d", delRec.Code)
	}

	// 7. Audit log has connect events without password
	auditReq := httptest.NewRequest(http.MethodGet, "/api/audit?action=connect.attach", nil)
	auditRec := httptest.NewRecorder()
	srv.ServeHTTP(auditRec, auditReq)
	if auditRec.Code != http.StatusOK || !strings.Contains(auditRec.Body.String(), "connect.attach") {
		t.Fatalf("expected connect.attach audit event, got %d: %s", auditRec.Code, auditRec.Body.String())
	}
	if strings.Contains(auditRec.Body.String(), "my-ultra-secret-redis-pass") {
		t.Fatalf("audit event leaked password")
	}
}

func TestConnectSecurityHardeningRegressions(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	// M2: Reject NUL bytes and invalid schema identifiers.
	for _, body := range []string{
		`{"kind":"postgres","host":"db.example.com","database":"app","username":"ro\u0000admin"}`,
		`{"kind":"postgres","host":"db.example.com","database":"app\nDROP","username":"ro"}`,
		`{"kind":"postgres","host":"db.example.com","database":"app","username":"ro","schemas":["public' OR 1=1"]}`,
		`{"kind":"rabbitmq","managementUrl":"http://mq.example.com:15672","vhost":".."}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/connect/probe", strings.NewReader(body))
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d: %s", body, rec.Code, rec.Body.String())
		}
	}

	// M5: SSRF-blocked attach writes connect.attach.blocked audit event.
	blockReq := httptest.NewRequest(http.MethodPost, "/api/connect/targets", strings.NewReader(`{"kind":"rabbitmq","managementUrl":"http://169.254.169.254:15672"}`))
	blockRec := httptest.NewRecorder()
	srv.ServeHTTP(blockRec, blockReq)
	if blockRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for SSRF attach, got %d", blockRec.Code)
	}
	auditReq := httptest.NewRequest(http.MethodGet, "/api/audit?action=connect.attach.blocked", nil)
	auditRec := httptest.NewRecorder()
	srv.ServeHTTP(auditRec, auditReq)
	if auditRec.Code != http.StatusOK || !strings.Contains(auditRec.Body.String(), "connect.attach.blocked") {
		t.Fatalf("expected connect.attach.blocked audit event, got %d: %s", auditRec.Code, auditRec.Body.String())
	}

	// M6: URL-encoded password redaction & audit target sanitization.
	scrubbed := scrubConnectError("dial failed with p%40ss%2Fword and p@ss/word", "p@ss/word")
	if strings.Contains(scrubbed, "p@ss/word") || strings.Contains(scrubbed, "p%40ss%2Fword") {
		t.Fatalf("expected raw and URL-encoded password redacted, got %q", scrubbed)
	}
	sanitized := sanitizeAuditTarget("kafka", "admin:s3cr3t@broker.local:9092\r\n", "", nil)
	if strings.Contains(sanitized, "s3cr3t") || strings.ContainsAny(sanitized, "\r\n") {
		t.Fatalf("expected credentials and control chars stripped from audit target, got %q", sanitized)
	}

	// M6: Non-admin /api/scrape/status hides detailed dynamic connect target errors.
	now := time.Now().UTC()
	if err := srv.repo.SaveScrapeTarget(t.Context(), domain.ScrapeTarget{
		ID:        "conn-err-1",
		Name:      "ErrTarget",
		Kind:      "redis",
		Endpoint:  "redis.example.com:6379",
		LastRunAt: &now,
		LastError: "detailed internal connection error",
	}); err != nil {
		t.Fatalf("SaveScrapeTarget: %v", err)
	}
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer", Token: "viewer-tok", Role: "viewer"},
			{Name: "admin", Token: "admin-tok", Role: "admin"},
		},
	}))

	vReq := httptest.NewRequest(http.MethodGet, "/api/scrape/status", nil)
	vReq.Header.Set("Authorization", "Bearer viewer-tok")
	vRec := httptest.NewRecorder()
	srv.ServeHTTP(vRec, vReq)
	if vRec.Code != http.StatusOK || strings.Contains(vRec.Body.String(), "detailed internal connection error") {
		t.Fatalf("viewer should not see detailed dynamic error, got %d: %s", vRec.Code, vRec.Body.String())
	}
	if !strings.Contains(vRec.Body.String(), "admin view required") {
		t.Fatalf("expected redacted admin-only message for viewer, got %s", vRec.Body.String())
	}

	aReq := httptest.NewRequest(http.MethodGet, "/api/scrape/status", nil)
	aReq.Header.Set("Authorization", "Bearer admin-tok")
	aRec := httptest.NewRecorder()
	srv.ServeHTTP(aRec, aReq)
	if aRec.Code != http.StatusOK || !strings.Contains(aRec.Body.String(), "detailed internal connection error") {
		t.Fatalf("admin should see detailed dynamic error, got %d: %s", aRec.Code, aRec.Body.String())
	}

	// QA-P3-1 + QA-P3-2: Bracketed IPv6 literal normalization and non-null sampleResources array.
	ipv6Req := httptest.NewRequest(http.MethodPost, "/api/connect/probe", strings.NewReader(`{"kind":"redis","host":"[::1]","port":6379}`))
	ipv6Req.Header.Set("Authorization", "Bearer admin-tok")
	ipv6Rec := httptest.NewRecorder()
	srv.ServeHTTP(ipv6Rec, ipv6Req)
	if ipv6Rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for bracketed IPv6 probe, got %d: %s", ipv6Rec.Code, ipv6Rec.Body.String())
	}
	if strings.Contains(ipv6Rec.Body.String(), `"sampleResources":null`) {
		t.Fatalf("sampleResources must be [] rather than null: %s", ipv6Rec.Body.String())
	}
	var ipv6Resp connectProbeResponse
	if err := json.Unmarshal(ipv6Rec.Body.Bytes(), &ipv6Resp); err != nil {
		t.Fatalf("decode ipv6 probe: %v", err)
	}
	if ipv6Resp.Ok || !ipv6Resp.BlockedBySSRF {
		t.Fatalf("expected ok=false, blockedBySSRF=true for [::1], got %+v", ipv6Resp)
	}
	if ipv6Resp.Endpoint != "[::1]:6379" {
		t.Fatalf("expected normalized endpoint [::1]:6379, got %q", ipv6Resp.Endpoint)
	}
	if ipv6Resp.SampleResources == nil {
		t.Fatalf("expected non-nil empty SampleResources slice")
	}
}
