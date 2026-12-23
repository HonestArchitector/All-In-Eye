//go:build !enterprise

package api

import (
	"net/http"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
)

type enterpriseState struct{}

func newEnterpriseState() enterpriseState {
	return enterpriseState{}
}

func (s *Server) registerEnterpriseRoutes() {
	s.mux.HandleFunc("GET /api/enterprise/license", s.withRole(auth.RoleViewer, s.handleOSSLicenseStatus))

	// Return explicit 501 Not Implemented instead of falling through to the SPA HTML handler.
	s.mux.HandleFunc("/scim/v2/", s.handleEnterpriseUnavailable)
	s.mux.HandleFunc("GET /api/federation/compare", s.handleEnterpriseUnavailable)
	s.mux.HandleFunc("POST /api/ingest/cloud", s.handleEnterpriseUnavailable)
	s.mux.HandleFunc("POST /api/mcp", s.handleEnterpriseUnavailable)
	s.mux.HandleFunc("GET /api/mcp/sse", s.handleEnterpriseUnavailable)
}

func (s *Server) handleOSSLicenseStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"edition":  "oss",
		"valid":    false,
		"features": []string{},
	})
}

func (s *Server) handleEnterpriseUnavailable(w http.ResponseWriter, _ *http.Request) {
	writeError(w, http.StatusNotImplemented, "this endpoint requires AINE Enterprise edition")
}
