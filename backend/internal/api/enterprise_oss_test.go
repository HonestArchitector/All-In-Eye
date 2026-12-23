//go:build !enterprise

package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func TestOSSBuildEditionAndEnterpriseRoutesDisabled(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	recLic := httptest.NewRecorder()
	srv.ServeHTTP(recLic, httptest.NewRequest(http.MethodGet, "/api/enterprise/license", nil))
	if recLic.Code != http.StatusOK || !strings.Contains(recLic.Body.String(), `"edition":"oss"`) {
		t.Fatalf("unexpected OSS license status: %d %s", recLic.Code, recLic.Body.String())
	}

	// Enterprise-only endpoints must return 501 Not Implemented in OSS builds.
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/scim/v2/Users"},
		{http.MethodPost, "/scim/v2/Users"},
		{http.MethodGet, "/api/federation/compare"},
		{http.MethodPost, "/api/ingest/cloud"},
		{http.MethodPost, "/api/mcp"},
		{http.MethodGet, "/api/mcp/sse"},
	} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != http.StatusNotImplemented {
			t.Errorf("%s %s in OSS build: expected 501, got %d (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}
