package domain

import (
	"sort"
	"strings"
)

// BlastRadiusPeer describes a peer service coupled to the target service directly or via a shared resource.
type BlastRadiusPeer struct {
	ServiceID   string   `json:"serviceId"`
	ServiceName string   `json:"serviceName"`
	Owner       string   `json:"owner,omitempty"`
	Via         []string `json:"via"`
}

// ServiceBlastRadius summarizes the direct and shared-resource blast radius of a single service.
type ServiceBlastRadius struct {
	ServiceID          string            `json:"serviceId"`
	ServiceName        string            `json:"serviceName"`
	Owner              string            `json:"owner,omitempty"`
	AffectedOwners     []string          `json:"affectedOwners,omitempty"`
	ConnectedResources []Resource        `json:"connectedResources"`
	AffectedPeers      []BlastRadiusPeer `json:"affectedPeers"`
	TotalAffectedNodes int               `json:"totalAffectedNodes"`
}

// ComputeServiceBlastRadius calculates connected resources and peer services affected by changes to serviceID.
// serviceID may match either Service.ID or case-insensitive Service.Name.
func ComputeServiceBlastRadius(topo Topology, serviceID string) (ServiceBlastRadius, bool) {
	query := strings.TrimSpace(serviceID)
	var target Service
	found := false
	servicesByID := make(map[string]Service, len(topo.Services))
	for _, s := range topo.Services {
		servicesByID[s.ID] = s
		if s.ID == query || strings.EqualFold(s.Name, query) {
			target = s
			found = true
		}
	}
	if !found {
		return ServiceBlastRadius{}, false
	}

	resourcesByID := make(map[string]Resource)
	for _, c := range topo.Containers {
		for _, r := range c.Resources {
			resourcesByID[r.ID] = r
		}
	}

	// Find resources directly touched by target service and direct service-to-service peers.
	touchedRes := make(map[string]Resource)
	peerVia := make(map[string]map[string]struct{})
	addPeer := func(peerID, via string) {
		if peerID == target.ID {
			return
		}
		if _, ok := servicesByID[peerID]; !ok {
			return
		}
		if peerVia[peerID] == nil {
			peerVia[peerID] = make(map[string]struct{})
		}
		peerVia[peerID][via] = struct{}{}
	}

	for _, e := range topo.Edges {
		if e.From == target.ID {
			if r, ok := resourcesByID[e.To]; ok {
				touchedRes[r.ID] = r
			} else {
				addPeer(e.To, string(e.Kind))
			}
		} else if e.To == target.ID {
			if r, ok := resourcesByID[e.From]; ok {
				touchedRes[r.ID] = r
			} else {
				addPeer(e.From, string(e.Kind))
			}
		}
	}

	// Find peer services sharing any touched resource.
	for _, e := range topo.Edges {
		if r, ok := touchedRes[e.To]; ok && e.From != target.ID {
			addPeer(e.From, r.Name)
		}
		if r, ok := touchedRes[e.From]; ok && e.To != target.ID {
			addPeer(e.To, r.Name)
		}
	}

	connected := make([]Resource, 0, len(touchedRes))
	for _, r := range touchedRes {
		connected = append(connected, r)
	}
	sort.Slice(connected, func(i, j int) bool { return connected[i].ID < connected[j].ID })

	ownerSet := make(map[string]struct{})
	peers := make([]BlastRadiusPeer, 0, len(peerVia))
	for pid, viaSet := range peerVia {
		via := make([]string, 0, len(viaSet))
		for v := range viaSet {
			via = append(via, v)
		}
		sort.Strings(via)
		peerSvc := servicesByID[pid]
		owner := strings.TrimSpace(peerSvc.Owner)
		if owner != "" {
			ownerSet[owner] = struct{}{}
		}
		peers = append(peers, BlastRadiusPeer{
			ServiceID:   pid,
			ServiceName: peerSvc.Name,
			Owner:       owner,
			Via:         via,
		})
	}
	sort.Slice(peers, func(i, j int) bool { return peers[i].ServiceID < peers[j].ServiceID })

	var affectedOwners []string
	if len(ownerSet) > 0 {
		affectedOwners = make([]string, 0, len(ownerSet))
		for o := range ownerSet {
			affectedOwners = append(affectedOwners, o)
		}
		sort.Strings(affectedOwners)
	}

	return ServiceBlastRadius{
		ServiceID:          target.ID,
		ServiceName:        target.Name,
		Owner:              strings.TrimSpace(target.Owner),
		AffectedOwners:     affectedOwners,
		ConnectedResources: connected,
		AffectedPeers:      peers,
		TotalAffectedNodes: len(connected) + len(peers),
	}, true
}
