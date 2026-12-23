package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	ProtocolVersion = "2024-11-05"
	ServerName      = "aine-mcp"
	ServerVersion   = "0.1.0"
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type toolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

type toolCallParams struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments"`
}

type toolCallResult struct {
	Content []toolContent `json:"content"`
	IsError bool          `json:"isError,omitempty"`
}

type toolContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// Server implements a lightweight stdio Model Context Protocol (MCP) server for All In Eye.
type Server struct {
	source DataSource
}

func NewServer(source DataSource) *Server {
	return &Server{source: source}
}

// ServeStdio reads newline-delimited JSON-RPC 2.0 requests from in and writes responses to out.
func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	// Allow large JSON-RPC messages (up to 4 MiB).
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(out)

	for scanner.Scan() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		resp := s.HandleMessage(ctx, []byte(line))
		if resp == nil {
			// Notification without id: no response per JSON-RPC 2.0.
			continue
		}
		if err := enc.Encode(resp); err != nil {
			return err
		}
	}
	return scanner.Err()
}

// HandleMessage processes a single JSON-RPC 2.0 request and returns a response (or nil for notifications).
func (s *Server) HandleMessage(ctx context.Context, raw []byte) *rpcResponse {
	var req rpcRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		return &rpcResponse{
			JSONRPC: "2.0",
			Error:   &rpcError{Code: -32700, Message: "parse error: " + err.Error()},
		}
	}
	isNotification := len(req.ID) == 0 || string(req.ID) == "null"

	switch req.Method {
	case "initialize":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": ProtocolVersion,
				"capabilities": map[string]any{
					"tools": map[string]any{},
				},
				"serverInfo": map[string]any{
					"name":    ServerName,
					"version": ServerVersion,
				},
			},
		}
	case "notifications/initialized":
		return nil
	case "ping":
		if isNotification {
			return nil
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}
	case "tools/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": s.toolDefinitions()},
		}
	case "tools/call":
		var params toolCallParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "invalid tool call params: " + err.Error()},
			}
		}
		res := s.callTool(ctx, params)
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  res,
		}
	default:
		if isNotification {
			return nil
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "method not found: " + req.Method},
		}
	}
}

func (s *Server) toolDefinitions() []toolDefinition {
	return []toolDefinition{
		{
			Name:        "get_topology_summary",
			Description: "Returns the live distributed system topology: services, infrastructure containers (Kafka, Redis, PostgreSQL, RabbitMQ), logical resources (topics, tables, queues, caches), and data-flow edges.",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "get_blast_radius",
			Description: "Computes the cross-service blast radius for a given service ID or name: all connected infrastructure resources and peer services coupled directly or via shared topics/tables/caches.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"serviceId": map[string]any{
						"type":        "string",
						"description": "Service ID (e.g. 'svc:service-a') or service name (e.g. 'Service A').",
					},
				},
				"required": []string{"serviceId"},
			},
		},
		{
			Name:        "get_findings",
			Description: "Returns explainable cross-service architectural findings (Shared DB Table, Orphan Topic/Queue, Distributed Cycle, High Blast Radius) with factual evidence and confidence levels.",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "get_service_architecture",
			Description: "Returns the internal module architecture of a service from its Iris facts.json snapshot along with resource-to-module code bindings.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"serviceId": map[string]any{
						"type":        "string",
						"description": "Service ID (e.g. 'svc:service-a') or service name.",
					},
				},
				"required": []string{"serviceId"},
			},
		},
		{
			Name:        "compare_releases",
			Description: "Compares two saved topology snapshots (or a snapshot against the current live topology) to show added/removed services, resources, and edges. Omit 'from' to list available release snapshots.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"from": map[string]any{
						"type":        "string",
						"description": "Base snapshot ID. If omitted, returns the list of saved release snapshots.",
					},
					"to": map[string]any{
						"type":        "string",
						"description": "Target snapshot ID or 'live' (default: 'live').",
					},
				},
			},
		},
	}
}

func (s *Server) callTool(ctx context.Context, params toolCallParams) toolCallResult {
	switch params.Name {
	case "get_topology_summary":
		topo, err := s.source.GetTopology(ctx)
		if err != nil {
			return errorResult(err.Error())
		}
		return jsonResult(topo)

	case "get_blast_radius":
		serviceID, _ := params.Arguments["serviceId"].(string)
		if strings.TrimSpace(serviceID) == "" {
			return errorResult("serviceId is required")
		}
		topo, err := s.source.GetTopology(ctx)
		if err != nil {
			return errorResult(err.Error())
		}
		res, ok := domain.ComputeServiceBlastRadius(topo, serviceID)
		if !ok {
			return errorResult(fmt.Sprintf("service not found: %s", serviceID))
		}
		return jsonResult(res)

	case "get_findings":
		findings, err := s.source.GetHeuristics(ctx)
		if err != nil {
			return errorResult(err.Error())
		}
		return jsonResult(map[string]any{
			"count":    len(findings),
			"findings": findings,
		})

	case "get_service_architecture":
		query, _ := params.Arguments["serviceId"].(string)
		if strings.TrimSpace(query) == "" {
			return errorResult("serviceId is required")
		}
		resolvedID := strings.TrimSpace(query)
		if topo, err := s.source.GetTopology(ctx); err == nil {
			for _, svc := range topo.Services {
				if svc.ID == resolvedID || strings.EqualFold(svc.Name, resolvedID) {
					resolvedID = svc.ID
					break
				}
			}
		}
		snap, err := s.source.GetServiceSnapshot(ctx, resolvedID)
		if errors.Is(err, store.ErrNotFound) {
			return errorResult(fmt.Sprintf("no architecture snapshot found for service: %s", query))
		}
		if err != nil {
			return errorResult(err.Error())
		}
		allBindings, _ := s.source.GetBindings(ctx)
		var svcBindings []domain.ResourceBinding
		for _, b := range allBindings {
			if b.ServiceID == resolvedID {
				svcBindings = append(svcBindings, b)
			}
		}
		var parsedFacts any
		if len(snap.FactsJSON) > 0 {
			_ = json.Unmarshal(snap.FactsJSON, &parsedFacts)
		}
		return jsonResult(map[string]any{
			"serviceId":        snap.ServiceID,
			"version":          snap.Version,
			"language":         snap.Language,
			"updatedAt":        snap.UpdatedAt,
			"facts":            parsedFacts,
			"resourceBindings": svcBindings,
		})

	case "compare_releases":
		fromID, _ := params.Arguments["from"].(string)
		toID, _ := params.Arguments["to"].(string)
		if strings.TrimSpace(fromID) == "" {
			snaps, err := s.source.ListTopologySnapshots(ctx)
			if err != nil {
				return errorResult(err.Error())
			}
			return jsonResult(map[string]any{
				"snapshots": snaps,
			})
		}
		diff, err := s.source.GetTopologyDiff(ctx, strings.TrimSpace(fromID), strings.TrimSpace(toID))
		if err != nil {
			return errorResult(err.Error())
		}
		// Return summary and changed entities (omit full base/target copies to keep LLM context compact).
		return jsonResult(map[string]any{
			"from":              diff.From,
			"to":                diff.To,
			"summary":           diff.Summary,
			"addedServices":     diff.AddedServices,
			"removedServices":   diff.RemovedServices,
			"addedContainers":   diff.AddedContainers,
			"removedContainers": diff.RemovedContainers,
			"addedResources":    diff.AddedResources,
			"removedResources":  diff.RemovedResources,
			"addedEdges":        diff.AddedEdges,
			"removedEdges":      diff.RemovedEdges,
		})

	default:
		return errorResult("unknown tool: " + params.Name)
	}
}

func jsonResult(v any) toolCallResult {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return errorResult("marshal result: " + err.Error())
	}
	return toolCallResult{
		Content: []toolContent{{Type: "text", Text: string(b)}},
	}
}

func errorResult(msg string) toolCallResult {
	return toolCallResult{
		Content: []toolContent{{Type: "text", Text: msg}},
		IsError: true,
	}
}
