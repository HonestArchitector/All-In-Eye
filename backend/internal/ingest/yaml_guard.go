package ingest

import (
	"bytes"
	"fmt"
	"io"

	"gopkg.in/yaml.v3"
)

const (
	maxIngestYAMLBytes   = 2 << 20 // 2 MiB
	maxYAMLDepth         = 32
	maxYAMLNodes         = 25000
	maxYAMLAliases       = 32
	maxYAMLExpandedNodes = 50000
	maxYAMLDocuments     = 200
)

// validateYAMLPayload parses raw YAML into yaml.Node trees (without expanding aliases)
// and enforces byte, document, depth, cumulative node-count, cumulative alias-count,
// expanded-node-count, and nested-alias limits to defend against YAML bomb DoS payloads.
func validateYAMLPayload(data []byte, multiDoc bool) error {
	if len(data) > maxIngestYAMLBytes {
		return fmt.Errorf("yaml payload exceeds maximum size of %d bytes", maxIngestYAMLBytes)
	}

	dec := yaml.NewDecoder(bytes.NewReader(data))
	v := yamlGuardVisitor{}
	var docs int
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("parse yaml: %w", err)
		}
		docs++
		if !multiDoc && docs > 1 {
			return fmt.Errorf("yaml payload must contain a single document")
		}
		if docs > maxYAMLDocuments {
			return fmt.Errorf("yaml payload exceeds maximum document count of %d", maxYAMLDocuments)
		}

		// Per-document cycle tracking and anchor scope.
		v.visited = make(map[*yaml.Node]struct{})
		v.anchorSizes = make(map[string]int)
		if _, err := v.walk(&doc, 0, false); err != nil {
			return err
		}
	}
	return nil
}

type yamlGuardVisitor struct {
	nodes         int
	aliases       int
	expandedNodes int
	visited       map[*yaml.Node]struct{}
	anchorSizes   map[string]int
}

func (v *yamlGuardVisitor) walk(node *yaml.Node, depth int, insideAnchor bool) (int, error) {
	if node == nil {
		return 0, nil
	}
	if _, seen := v.visited[node]; seen {
		return 0, fmt.Errorf("yaml payload contains cyclic node reference")
	}
	v.visited[node] = struct{}{}

	if depth > maxYAMLDepth {
		return 0, fmt.Errorf("yaml payload exceeds maximum nesting depth of %d", maxYAMLDepth)
	}
	v.nodes++
	if v.nodes > maxYAMLNodes {
		return 0, fmt.Errorf("yaml payload exceeds maximum node count of %d", maxYAMLNodes)
	}

	if node.Kind == yaml.AliasNode {
		v.aliases++
		if v.aliases > maxYAMLAliases {
			return 0, fmt.Errorf("yaml payload exceeds maximum alias count of %d", maxYAMLAliases)
		}
		if insideAnchor {
			return 0, fmt.Errorf("yaml payload contains nested alias inside anchored subtree")
		}
		expanded := v.anchorSizes[node.Value]
		if expanded <= 0 {
			expanded = 1
		}
		v.expandedNodes += expanded
		if v.expandedNodes > maxYAMLExpandedNodes {
			return 0, fmt.Errorf("yaml payload exceeds maximum expanded node count of %d", maxYAMLExpandedNodes)
		}
		// Never recurse into node.Alias to avoid exponential traversal on crafted graphs.
		return expanded, nil
	}

	v.expandedNodes++
	if v.expandedNodes > maxYAMLExpandedNodes {
		return 0, fmt.Errorf("yaml payload exceeds maximum expanded node count of %d", maxYAMLExpandedNodes)
	}

	subtreeNodes := 1
	childInsideAnchor := insideAnchor || node.Anchor != ""
	nextDepth := depth
	if node.Kind != yaml.DocumentNode {
		nextDepth++
	}
	for _, child := range node.Content {
		childNodes, err := v.walk(child, nextDepth, childInsideAnchor)
		if err != nil {
			return 0, err
		}
		subtreeNodes += childNodes
	}
	if node.Anchor != "" {
		v.anchorSizes[node.Anchor] = subtreeNodes
	}
	return subtreeNodes, nil
}
