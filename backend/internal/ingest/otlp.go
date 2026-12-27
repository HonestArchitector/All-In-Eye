package ingest

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	maxSpansPerOTLPRequest      = 5000
	maxLogsPerOTLPRequest       = 5000
	maxProtoAttrsPerItem        = 64
	maxOperationsPerEdge        = 32
	maxOwnerServicesPerResource = 64
	maxResourceBlocksPerRequest = 512
	maxScopeBlocksPerRequest    = 1024
	maxServicesPerBatch         = 1000
)

// Minimal OTLP/HTTP JSON structures (ExportTraceServiceRequest).
// Using explicit stdlib structs avoids heavy protobuf/gRPC dependencies for the MVP.
type otlpExportRequest struct {
	ResourceSpans []otlpResourceSpan `json:"resourceSpans"`
}

type otlpResourceSpan struct {
	Resource   otlpResource    `json:"resource"`
	ScopeSpans []otlpScopeSpan `json:"scopeSpans"`
}

type otlpResource struct {
	Attributes []otlpKeyValue `json:"attributes"`
}

type otlpScopeSpan struct {
	Spans []otlpSpan `json:"spans"`
}

type otlpSpanStatus struct {
	Code    int    `json:"code"` // 0=UNSET, 1=OK, 2=ERROR
	Message string `json:"message"`
}

type otlpSpan struct {
	TraceID           string         `json:"traceId"`
	SpanID            string         `json:"spanId"`
	ParentSpanID      string         `json:"parentSpanId"`
	Name              string         `json:"name"`
	Kind              int            `json:"kind"` // 1=INTERNAL, 2=SERVER, 3=CLIENT, 4=PRODUCER, 5=CONSUMER
	StartTimeUnixNano any            `json:"startTimeUnixNano"`
	EndTimeUnixNano   any            `json:"endTimeUnixNano"`
	Attributes        []otlpKeyValue `json:"attributes"`
	Status            otlpSpanStatus `json:"status"`
}

type otlpKeyValue struct {
	Key   string       `json:"key"`
	Value otlpAnyValue `json:"value"`
}

type otlpAnyValue struct {
	StringValue string `json:"stringValue"`
	IntValue    any    `json:"intValue"`
}

// ParseOTLPTraces extracts services, infrastructure containers, sub-resources (tables, topics, caches),
// and directed edges from an OTLP/HTTP JSON trace payload.
func ParseOTLPTraces(data []byte) (domain.IngestBatch, error) {
	var req otlpExportRequest
	if err := json.Unmarshal(data, &req); err != nil {
		return domain.IngestBatch{}, fmt.Errorf("decode otlp traces json: %w", err)
	}
	return buildBatchFromOTLPRequest(req), nil
}

func processSpan(
	svcID string,
	src domain.Source,
	span otlpSpan,
	latencyMs float64,
	attrs map[string]string,
	services map[string]domain.Service,
	containers map[string]domain.Container,
	resources map[string]domain.Resource,
	edges map[string]domain.Edge,
	now time.Time,
) {
	isErr := spanIsError(span, attrs)

	// 1. Messaging (Kafka, RabbitMQ, etc.)
	if msgSys := strings.ToLower(attrs["messaging.system"]); msgSys != "" {
		dest := ScrubPII(firstNonEmpty(attrs["messaging.destination.name"], attrs["messaging.destination"]))
		if dest == "" {
			return
		}
		cKind, cName, rKind := classifyMessaging(msgSys)
		cID, cName := CanonicalBrokerOrCacheContainer(cKind, cName)
		containers[cID] = domain.Container{ID: cID, Name: cName, Kind: cKind}

		rID := CanonicalResourceID(cID, dest)
		addResource(resources, domain.Resource{
			ID:            rID,
			ContainerID:   cID,
			Name:          dest,
			Kind:          rKind,
			OwnerServices: []string{svcID},
		})

		op := strings.ToLower(firstNonEmpty(attrs["messaging.operation.name"], attrs["messaging.operation"]))
		isConsumer := span.Kind == 5 || op == "receive" || op == "process" || op == "consume"
		if isConsumer {
			// Data flows FROM topic/queue TO consumer service.
			addEdge(edges, rID, svcID, domain.EdgeQueue, cName, domain.DirectionOut, "consume", src, latencyMs, isErr)
		} else {
			// Producer sends data FROM service TO topic/queue.
			addEdge(edges, svcID, rID, domain.EdgeQueue, cName, domain.DirectionOut, "publish", src, latencyMs, isErr)
		}
		return
	}

	// 2. Database & Cache (PostgreSQL, MySQL, MongoDB, Redis)
	if dbSys := strings.ToLower(attrs["db.system"]); dbSys != "" {
		if dbSys == "redis" {
			rawKey := firstNonEmpty(attrs["db.statement"], attrs["db.query.text"], span.Name)
			cacheName := NormalizeRedisKey(rawKey)
			cID, cName := CanonicalBrokerOrCacheContainer(domain.ContainerRedis, "Redis")
			containers[cID] = domain.Container{ID: cID, Name: cName, Kind: domain.ContainerRedis}

			rID := CanonicalResourceID(cID, cacheName)
			addResource(resources, domain.Resource{
				ID:            rID,
				ContainerID:   cID,
				Name:          cacheName,
				Kind:          domain.ResourceCache,
				OwnerServices: []string{svcID},
			})
			op := strings.ToUpper(firstNonEmpty(attrs["db.operation.name"], attrs["db.operation"], "CACHE"))
			addEdge(edges, svcID, rID, domain.EdgeCache, "RESP / Redis", domain.DirectionBoth, op, src, latencyMs, isErr)
			return
		}

		rawHost := firstNonEmpty(attrs["server.address"], attrs["net.peer.name"], attrs["network.peer.address"])
		rawDB := firstNonEmpty(attrs["db.namespace"], attrs["db.name"])
		cKind, fallbackName := classifyDB(dbSys)
		cID, cName := CanonicalDBContainer(cKind, fallbackName, rawHost, rawDB)
		containers[cID] = domain.Container{ID: cID, Name: cName, Kind: cKind}

		rawSQL := firstNonEmpty(attrs["db.query.text"], attrs["db.statement"])
		var tables []string
		explicitTable := NormalizeSQLTableName(ScrubPII(firstNonEmpty(
			attrs["db.collection.name"],
			attrs["db.sql.table"],
		)))
		if explicitTable != "" {
			tables = []string{explicitTable}
		} else {
			extracted := ExtractSQLTables(rawSQL)
			for _, tbl := range extracted {
				cleaned := ScrubPII(tbl)
				if cleaned != "" {
					tables = append(tables, cleaned)
				}
			}
		}

		if len(tables) > 0 {
			baseOp := strings.ToUpper(firstNonEmpty(attrs["db.operation.name"], attrs["db.operation"], ExtractSQLStatementVerb(rawSQL), "QUERY"))
			isRead := baseOp == "SELECT" || baseOp == "FIND" || baseOp == "GET"
			for i, tbl := range tables {
				rID := CanonicalResourceID(cID, tbl)
				addResource(resources, domain.Resource{
					ID:            rID,
					ContainerID:   cID,
					Name:          tbl,
					Kind:          domain.ResourceTable,
					OwnerServices: []string{svcID},
				})
				op, dir := baseOp, domain.DirectionOut
				if isRead {
					dir = domain.DirectionIn
				} else if i > 0 {
					// Secondary tables referenced in INSERT ... SELECT / UPDATE ... FROM / DELETE ... USING are reads.
					op, dir = "SELECT", domain.DirectionIn
				}
				addEdge(edges, svcID, rID, domain.EdgeDB, cName, dir, op, src, latencyMs, isErr)
			}
			return
		}

		// No table observable (e.g., TLS / Beyla span without SQL attributes).
		resName := firstNonEmpty(NormalizeDBName(rawDB, cKind), "database (tables not visible)")
		rID := CanonicalResourceID(cID, resName)
		addResource(resources, domain.Resource{
			ID:            rID,
			ContainerID:   cID,
			Name:          resName,
			Kind:          domain.ResourceDatabase,
			OwnerServices: []string{svcID},
		})
		op := strings.ToUpper(firstNonEmpty(attrs["db.operation.name"], attrs["db.operation"], "QUERY"))
		addEdge(edges, svcID, rID, domain.EdgeDB, cName, domain.DirectionBoth, op, src, latencyMs, isErr)
		return
	}

	// 3. Service-to-Service HTTP / gRPC client calls (including Grafana Beyla eBPF spans)
	if span.Kind == 3 {
		rawPeer := firstNonEmpty(attrs["peer.service"], attrs["server.address"], attrs["net.peer.name"], attrs["network.peer.address"])
		peer := ScrubPII(normalizePeerServiceName(rawPeer))
		if peer == "" {
			return
		}
		peerID := SlugifyID("svc", peer)
		if _, exists := services[peerID]; !exists && len(services) < maxServicesPerBatch {
			services[peerID] = domain.Service{
				ID:       peerID,
				Name:     peer,
				Source:   src,
				LastSeen: now,
			}
		}
		if rpcSys := strings.ToLower(attrs["rpc.system"]); rpcSys != "" {
			proto := strings.ToUpper(rpcSys)
			if rpcSys == "grpc" {
				proto = "gRPC"
			}
			op := strings.Trim(firstNonEmpty(attrs["rpc.service"], "")+"/"+firstNonEmpty(attrs["rpc.method"], ""), "/")
			if op == "" {
				op = firstNonEmpty(span.Name, "RPC")
			}
			op = ScrubPII(op)
			addEdge(edges, svcID, peerID, domain.EdgeHTTP, proto, domain.DirectionOut, op, src, latencyMs, isErr)
			return
		}
		route := NormalizeHTTPRoute(firstNonEmpty(attrs["http.route"], attrs["url.path"], "/"))
		method := strings.ToUpper(firstNonEmpty(attrs["http.request.method"], attrs["http.method"], "CALL"))
		addEdge(edges, svcID, peerID, domain.EdgeHTTP, "HTTP/REST", domain.DirectionOut, method+" "+route, src, latencyMs, isErr)
	}
}

var (
	k8sDeploymentPodSuffixRe  = regexp.MustCompile(`-[a-z0-9]{8,10}-[a-z0-9]{5}$`)
	k8sStatefulSetOrdSuffixRe = regexp.MustCompile(`-[0-9]+$`)
)

// NormalizeK8sPodName strips Kubernetes ReplicaSet+Pod hashes (e.g. "payments-api-7f8b9c4d5-x2k9p" -> "payments-api")
// and StatefulSet ordinal suffixes (e.g. "orders-worker-0" -> "orders-worker") while preserving names like "api-v2".
func NormalizeK8sPodName(pod string) string {
	p := strings.TrimSpace(pod)
	if p == "" {
		return ""
	}
	if stripped := k8sDeploymentPodSuffixRe.ReplaceAllString(p, ""); stripped != "" && stripped != p {
		return stripped
	}
	if stripped := k8sStatefulSetOrdSuffixRe.ReplaceAllString(p, ""); stripped != "" && stripped != p {
		return stripped
	}
	return p
}

func resolveOTLPServiceName(resAttrs map[string]string) string {
	svc := strings.TrimSpace(resAttrs["service.name"])
	if svc != "" && !strings.HasPrefix(strings.ToLower(svc), "unknown_service") {
		return svc
	}
	return firstNonEmpty(
		resAttrs["k8s.deployment.name"],
		resAttrs["k8s.statefulset.name"],
		resAttrs["k8s.daemonset.name"],
		resAttrs["k8s.container.name"],
		NormalizeK8sPodName(resAttrs["k8s.pod.name"]),
		svc,
	)
}

func resolveOTLPSource(resAttrs map[string]string) domain.Source {
	sdk := strings.ToLower(resAttrs["telemetry.sdk.name"])
	distro := strings.ToLower(resAttrs["telemetry.distro.name"])
	if strings.Contains(sdk, "beyla") || strings.Contains(distro, "beyla") {
		return domain.SourceBeyla
	}
	return domain.SourceOTLP
}

// normalizePeerServiceName trims optional :port and Kubernetes cluster DNS suffixes
// (e.g. "billing.payments.svc.cluster.local" -> "billing", "billing.payments.svc:8080" -> "billing").
func normalizePeerServiceName(peer string) string {
	p := strings.TrimSpace(peer)
	if p == "" {
		return ""
	}
	if hostPart, _, err := net.SplitHostPort(p); err == nil && hostPart != "" {
		p = hostPart
	}
	lower := strings.ToLower(p)
	if idx := strings.Index(lower, ".svc.cluster.local"); idx > 0 {
		p = p[:idx]
		if dot := strings.IndexByte(p, '.'); dot > 0 {
			p = p[:dot]
		}
		return p
	}
	if strings.HasSuffix(lower, ".svc") {
		p = p[:len(p)-len(".svc")]
		if dot := strings.IndexByte(p, '.'); dot > 0 {
			p = p[:dot]
		}
		return p
	}
	return p
}

func spanDurationMs(span otlpSpan) float64 {
	startNs, ok1 := parseUnixNano(span.StartTimeUnixNano)
	endNs, ok2 := parseUnixNano(span.EndTimeUnixNano)
	if !ok1 || !ok2 || endNs <= startNs {
		return 0
	}
	ms := float64(endNs-startNs) / 1e6
	return math.Round(ms*100) / 100
}

func parseUnixNano(v any) (int64, bool) {
	switch val := v.(type) {
	case string:
		n, err := strconv.ParseInt(strings.TrimSpace(val), 10, 64)
		return n, err == nil
	case float64:
		return int64(val), val > 0
	case int64:
		return val, val > 0
	default:
		return 0, false
	}
}

func classifyMessaging(sys string) (domain.ContainerKind, string, domain.ResourceKind) {
	switch {
	case strings.Contains(sys, "rabbit") || strings.Contains(sys, "amqp"):
		return domain.ContainerRabbitMQ, "RabbitMQ", domain.ResourceQueue
	default:
		return domain.ContainerKafka, "Kafka", domain.ResourceTopic
	}
}

func classifyDB(sys string) (domain.ContainerKind, string) {
	switch {
	case strings.Contains(sys, "postgres"):
		return domain.ContainerPostgres, "PostgreSQL"
	case strings.Contains(sys, "mysql") || strings.Contains(sys, "mariadb"):
		return domain.ContainerMySQL, "MySQL"
	case strings.Contains(sys, "mongo"):
		return domain.ContainerMongoDB, "MongoDB"
	default:
		return domain.ContainerOther, strings.ToUpper(sys)
	}
}

func addResource(m map[string]domain.Resource, r domain.Resource) {
	if existing, ok := m[r.ID]; ok {
		for _, owner := range r.OwnerServices {
			if owner == "" || len(existing.OwnerServices) >= maxOwnerServicesPerResource {
				continue
			}
			dup := false
			for _, cur := range existing.OwnerServices {
				if cur == owner {
					dup = true
					break
				}
			}
			if !dup {
				existing.OwnerServices = append(existing.OwnerServices, owner)
			}
		}
		m[r.ID] = existing
		return
	}
	if len(r.OwnerServices) > 0 {
		dedup := make([]string, 0, min(len(r.OwnerServices), maxOwnerServicesPerResource))
		for _, owner := range r.OwnerServices {
			if owner == "" || len(dedup) >= maxOwnerServicesPerResource {
				continue
			}
			dup := false
			for _, cur := range dedup {
				if cur == owner {
					dup = true
					break
				}
			}
			if !dup {
				dedup = append(dedup, owner)
			}
		}
		r.OwnerServices = dedup
	}
	m[r.ID] = r
}

func spanIsError(span otlpSpan, attrs map[string]string) bool {
	if span.Status.Code == 2 {
		return true
	}
	if strings.EqualFold(attrs["error"], "true") {
		return true
	}
	if codeStr := firstNonEmpty(attrs["http.response.status_code"], attrs["http.status_code"]); codeStr != "" {
		if code, err := strconv.Atoi(codeStr); err == nil && code >= 500 {
			return true
		}
	}
	return false
}

func addEdge(m map[string]domain.Edge, from, to string, kind domain.EdgeKind, protocol string, dir domain.EdgeDirection, op string, src domain.Source, latencyMs float64, isErr bool) {
	id := SlugifyID("edge", from, to)
	var errInc int64
	if isErr {
		errInc = 1
	}
	if existing, ok := m[id]; ok {
		if latencyMs > 0 {
			existing.AvgLatencyMs = math.Round(((existing.AvgLatencyMs*float64(existing.Count)+latencyMs)/float64(existing.Count+1))*100) / 100
			if latencyMs > existing.P95LatencyMs {
				existing.P95LatencyMs = latencyMs
			}
		}
		existing.Count++
		existing.ErrorCount += errInc
		if existing.Count > 0 && existing.ErrorCount > 0 {
			existing.ErrorRate = math.Round((float64(existing.ErrorCount)/float64(existing.Count))*10000) / 100
		}
		if existing.Direction != dir {
			existing.Direction = domain.DirectionBoth
		}
		if existing.Protocol == "" && protocol != "" {
			existing.Protocol = protocol
		}
		if op != "" && len(existing.Operations) < maxOperationsPerEdge {
			dup := false
			for _, cur := range existing.Operations {
				if cur == op {
					dup = true
					break
				}
			}
			if !dup {
				existing.Operations = append(existing.Operations, op)
			}
		}
		m[id] = existing
		return
	}
	var ops []string
	if op != "" {
		ops = []string{op}
	}
	var errRate float64
	if errInc > 0 {
		errRate = 100
	}
	m[id] = domain.Edge{
		ID:           id,
		From:         from,
		To:           to,
		Kind:         kind,
		Protocol:     protocol,
		Direction:    dir,
		Operations:   ops,
		AvgLatencyMs: latencyMs,
		P95LatencyMs: latencyMs,
		ErrorCount:   errInc,
		ErrorRate:    errRate,
		Count:        1,
		Source:       src,
	}
}

func attrsToMap(attrs []otlpKeyValue) map[string]string {
	limit := len(attrs)
	if limit > maxProtoAttrsPerItem {
		limit = maxProtoAttrsPerItem
	}
	m := make(map[string]string, limit)
	for i := 0; i < limit; i++ {
		kv := attrs[i]
		if kv.Value.StringValue != "" {
			m[kv.Key] = kv.Value.StringValue
		} else if kv.Value.IntValue != nil {
			m[kv.Key] = fmt.Sprint(kv.Value.IntValue)
		}
	}
	return m
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
