package ingest

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const maxDecompressedOTLPBytes = 32 << 20 // 32 MiB anti-zip-bomb ceiling

// ParseOTLPTracesAuto detects gzip compression and JSON vs Protobuf encoding
// (based on Content-Type / Content-Encoding / payload framing) and decodes OTLP traces.
func ParseOTLPTracesAuto(contentType, contentEncoding string, data []byte) (domain.IngestBatch, bool, error) {
	batch, _, isProto, err := ParseOTLPTracesAutoWithSpans(contentType, contentEncoding, data)
	return batch, isProto, err
}

// ParseOTLPTracesAutoWithSpans detects gzip compression and JSON vs Protobuf encoding,
// returning both the topology IngestBatch and normalized TraceSpan records.
func ParseOTLPTracesAutoWithSpans(contentType, contentEncoding string, data []byte) (domain.IngestBatch, []domain.TraceSpan, bool, error) {
	payload := data
	isGzip := strings.Contains(strings.ToLower(contentEncoding), "gzip") ||
		(len(payload) >= 2 && payload[0] == 0x1f && payload[1] == 0x8b)
	if isGzip {
		gr, err := gzip.NewReader(bytes.NewReader(payload))
		if err != nil {
			return domain.IngestBatch{}, nil, false, fmt.Errorf("gunzip otlp payload: %w", err)
		}
		decompressed, readErr := io.ReadAll(io.LimitReader(gr, maxDecompressedOTLPBytes+1))
		_ = gr.Close()
		if readErr != nil {
			return domain.IngestBatch{}, nil, false, fmt.Errorf("read gunzipped otlp payload: %w", readErr)
		}
		if len(decompressed) > maxDecompressedOTLPBytes {
			return domain.IngestBatch{}, nil, false, errors.New("decompressed otlp payload exceeds limit")
		}
		payload = decompressed
	}

	ct := strings.ToLower(contentType)
	isProto := strings.Contains(ct, "application/x-protobuf") || strings.Contains(ct, "application/protobuf")
	if !isProto {
		trimmed := bytes.TrimSpace(payload)
		if len(trimmed) > 0 && trimmed[0] != '{' && trimmed[0] != '[' {
			isProto = true
		}
	}

	if isProto {
		batch, spans, err := ParseOTLPTracesProtobufWithSpans(payload)
		return batch, spans, true, err
	}
	var req otlpExportRequest
	if err := json.Unmarshal(payload, &req); err != nil {
		return domain.IngestBatch{}, nil, false, fmt.Errorf("decode otlp traces json: %w", err)
	}
	return buildBatchFromOTLPRequest(req), extractTraceSpansFromOTLPRequest(req), false, nil
}

// ParseOTLPTracesProtobuf decodes a binary OTLP ExportTraceServiceRequest protobuf message
// without external protobuf runtime dependencies.
func ParseOTLPTracesProtobuf(data []byte) (domain.IngestBatch, error) {
	batch, _, err := ParseOTLPTracesProtobufWithSpans(data)
	return batch, err
}

// ParseOTLPTracesProtobufWithSpans decodes a binary OTLP ExportTraceServiceRequest protobuf message
// into both a topology IngestBatch and normalized TraceSpan records.
func ParseOTLPTracesProtobufWithSpans(data []byte) (domain.IngestBatch, []domain.TraceSpan, error) {
	req, err := decodeOTLPExportRequestProto(data)
	if err != nil {
		return domain.IngestBatch{}, nil, fmt.Errorf("decode otlp traces protobuf: %w", err)
	}
	return buildBatchFromOTLPRequest(req), extractTraceSpansFromOTLPRequest(req), nil
}

func buildBatchFromOTLPRequest(req otlpExportRequest) domain.IngestBatch {
	now := time.Now().UTC()
	services := make(map[string]domain.Service)
	containers := make(map[string]domain.Container)
	resources := make(map[string]domain.Resource)
	edges := make(map[string]domain.Edge)

	totalSpans := 0
	totalScopes := 0
	for i, rs := range req.ResourceSpans {
		if i >= maxResourceBlocksPerRequest || totalSpans >= maxSpansPerOTLPRequest || totalScopes >= maxScopeBlocksPerRequest {
			break
		}
		resAttrs := attrsToMap(rs.Resource.Attributes)
		serviceName := resolveOTLPServiceName(resAttrs)
		if serviceName == "" {
			continue
		}
		src := resolveOTLPSource(resAttrs)
		svcID := SlugifyID("svc", serviceName)
		if _, exists := services[svcID]; !exists && len(services) < maxServicesPerBatch {
			services[svcID] = domain.Service{
				ID:       svcID,
				Name:     serviceName,
				Language: resAttrs["telemetry.sdk.language"],
				Owner: firstNonEmpty(
					SanitizeOwner(resAttrs["service.owner"]),
					SanitizeOwner(resAttrs["aine.dev/owner"]),
					SanitizeOwner(resAttrs["owner"]),
					SanitizeOwner(resAttrs["team"]),
					SanitizeOwner(resAttrs["service.team"]),
					SanitizeOwner(resAttrs["k8s.namespace.name"]),
				),
				Domain:   firstNonEmpty(resAttrs["service.domain"], resAttrs["domain"], resAttrs["k8s.namespace.name"], resAttrs["service.namespace"]),
				Health:   firstNonEmpty(resAttrs["service.health"], "Healthy"),
				Source:   src,
				LastSeen: now,
			}
		}

		for _, ss := range rs.ScopeSpans {
			if totalScopes >= maxScopeBlocksPerRequest || totalSpans >= maxSpansPerOTLPRequest {
				break
			}
			totalScopes++
			for _, span := range ss.Spans {
				if totalSpans >= maxSpansPerOTLPRequest {
					break
				}
				totalSpans++
				attrs := attrsToMap(span.Attributes)
				latencyMs := spanDurationMs(span)
				processSpan(svcID, src, span, latencyMs, attrs, services, containers, resources, edges, now)
			}
		}
	}

	batch := domain.IngestBatch{
		Services:   make([]domain.Service, 0, len(services)),
		Containers: make([]domain.Container, 0, len(containers)),
		Resources:  make([]domain.Resource, 0, len(resources)),
		Edges:      make([]domain.Edge, 0, len(edges)),
	}
	for _, s := range services {
		batch.Services = append(batch.Services, s)
	}
	for _, c := range containers {
		batch.Containers = append(batch.Containers, c)
	}
	for _, r := range resources {
		batch.Resources = append(batch.Resources, r)
	}
	for _, e := range edges {
		batch.Edges = append(batch.Edges, e)
	}
	return batch
}

// --- Minimal protobuf wire-format reader for OTLP TraceService ---

type protoReader struct {
	buf []byte
	pos int
}

func (p *protoReader) eof() bool {
	return p.pos >= len(p.buf)
}

func (p *protoReader) readVarint() (uint64, error) {
	v, n := binary.Uvarint(p.buf[p.pos:])
	if n <= 0 {
		return 0, errors.New("invalid protobuf varint")
	}
	p.pos += n
	return v, nil
}

func (p *protoReader) readTag() (fieldNum uint64, wireType uint64, err error) {
	tag, err := p.readVarint()
	if err != nil {
		return 0, 0, err
	}
	return tag >> 3, tag & 0x7, nil
}

func (p *protoReader) readBytes() ([]byte, error) {
	n, err := p.readVarint()
	if err != nil {
		return nil, err
	}
	if n > uint64(len(p.buf)-p.pos) {
		return nil, errors.New("protobuf length exceeds buffer")
	}
	out := p.buf[p.pos : p.pos+int(n)]
	p.pos += int(n)
	return out, nil
}

func (p *protoReader) readFixed64() (uint64, error) {
	if len(p.buf)-p.pos < 8 {
		return 0, errors.New("protobuf fixed64 truncated")
	}
	v := binary.LittleEndian.Uint64(p.buf[p.pos : p.pos+8])
	p.pos += 8
	return v, nil
}

func (p *protoReader) readFixed32() (uint32, error) {
	if len(p.buf)-p.pos < 4 {
		return 0, errors.New("protobuf fixed32 truncated")
	}
	v := binary.LittleEndian.Uint32(p.buf[p.pos : p.pos+4])
	p.pos += 4
	return v, nil
}

func (p *protoReader) skip(wireType uint64) error {
	switch wireType {
	case 0: // varint
		_, err := p.readVarint()
		return err
	case 1: // 64-bit
		_, err := p.readFixed64()
		return err
	case 2: // length-delimited
		_, err := p.readBytes()
		return err
	case 5: // 32-bit
		_, err := p.readFixed32()
		return err
	default:
		return fmt.Errorf("unsupported protobuf wire type %d", wireType)
	}
}

func decodeOTLPExportRequestProto(data []byte) (otlpExportRequest, error) {
	var req otlpExportRequest
	r := &protoReader{buf: data}
	totalSpans := 0
	totalScopes := 0
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return req, err
		}
		if fieldNum == 1 && wireType == 2 {
			raw, err := r.readBytes()
			if err != nil {
				return req, err
			}
			if len(req.ResourceSpans) >= maxResourceBlocksPerRequest || totalSpans >= maxSpansPerOTLPRequest || totalScopes >= maxScopeBlocksPerRequest {
				break
			}
			rs, err := decodeOTLPResourceSpansProto(raw, &totalSpans, &totalScopes)
			if err != nil {
				return req, err
			}
			req.ResourceSpans = append(req.ResourceSpans, rs)
			if totalSpans >= maxSpansPerOTLPRequest || totalScopes >= maxScopeBlocksPerRequest {
				break
			}
		} else if err := r.skip(wireType); err != nil {
			return req, err
		}
	}
	return req, nil
}

func decodeOTLPResourceSpansProto(data []byte, totalSpans, totalScopes *int) (otlpResourceSpan, error) {
	var rs otlpResourceSpan
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return rs, err
		}
		switch {
		case fieldNum == 1 && wireType == 2:
			raw, err := r.readBytes()
			if err != nil {
				return rs, err
			}
			res, err := decodeOTLPResourceProto(raw)
			if err != nil {
				return rs, err
			}
			rs.Resource = res
		case fieldNum == 2 && wireType == 2:
			raw, err := r.readBytes()
			if err != nil {
				return rs, err
			}
			if *totalScopes >= maxScopeBlocksPerRequest || *totalSpans >= maxSpansPerOTLPRequest {
				return rs, nil
			}
			*totalScopes++
			ss, err := decodeOTLPScopeSpansProto(raw, totalSpans)
			if err != nil {
				return rs, err
			}
			rs.ScopeSpans = append(rs.ScopeSpans, ss)
			if *totalSpans >= maxSpansPerOTLPRequest || *totalScopes >= maxScopeBlocksPerRequest {
				return rs, nil
			}
		default:
			if err := r.skip(wireType); err != nil {
				return rs, err
			}
		}
	}
	return rs, nil
}

func decodeOTLPResourceProto(data []byte) (otlpResource, error) {
	var res otlpResource
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return res, err
		}
		if fieldNum == 1 && wireType == 2 {
			raw, err := r.readBytes()
			if err != nil {
				return res, err
			}
			if len(res.Attributes) >= maxProtoAttrsPerItem {
				continue
			}
			kv, err := decodeOTLPKeyValueProto(raw)
			if err != nil {
				return res, err
			}
			res.Attributes = append(res.Attributes, kv)
		} else if err := r.skip(wireType); err != nil {
			return res, err
		}
	}
	return res, nil
}

func decodeOTLPScopeSpansProto(data []byte, totalSpans *int) (otlpScopeSpan, error) {
	var ss otlpScopeSpan
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return ss, err
		}
		if fieldNum == 2 && wireType == 2 {
			raw, err := r.readBytes()
			if err != nil {
				return ss, err
			}
			if *totalSpans >= maxSpansPerOTLPRequest {
				return ss, nil
			}
			sp, err := decodeOTLPSpanProto(raw)
			if err != nil {
				return ss, err
			}
			ss.Spans = append(ss.Spans, sp)
			*totalSpans++
		} else if err := r.skip(wireType); err != nil {
			return ss, err
		}
	}
	return ss, nil
}

func decodeOTLPSpanProto(data []byte) (otlpSpan, error) {
	var sp otlpSpan
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return sp, err
		}
		switch {
		case fieldNum == 1 && wireType == 2: // trace_id
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			sp.TraceID = hex.EncodeToString(raw)
		case fieldNum == 2 && wireType == 2: // span_id
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			sp.SpanID = hex.EncodeToString(raw)
		case fieldNum == 4 && wireType == 2: // parent_span_id
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			sp.ParentSpanID = hex.EncodeToString(raw)
		case fieldNum == 5 && wireType == 2: // name
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			sp.Name = string(raw)
		case fieldNum == 6 && wireType == 0: // kind
			v, err := r.readVarint()
			if err != nil {
				return sp, err
			}
			sp.Kind = int(v)
		case fieldNum == 7 && wireType == 1: // start_time_unix_nano (fixed64)
			v, err := r.readFixed64()
			if err != nil {
				return sp, err
			}
			sp.StartTimeUnixNano = int64(v)
		case fieldNum == 8 && wireType == 1: // end_time_unix_nano (fixed64)
			v, err := r.readFixed64()
			if err != nil {
				return sp, err
			}
			sp.EndTimeUnixNano = int64(v)
		case fieldNum == 9 && wireType == 2: // attributes
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			if len(sp.Attributes) >= maxProtoAttrsPerItem {
				continue
			}
			kv, err := decodeOTLPKeyValueProto(raw)
			if err != nil {
				return sp, err
			}
			sp.Attributes = append(sp.Attributes, kv)
		case fieldNum == 15 && wireType == 2: // status
			raw, err := r.readBytes()
			if err != nil {
				return sp, err
			}
			sr := &protoReader{buf: raw}
			for !sr.eof() {
				sf, sw, err := sr.readTag()
				if err != nil {
					break
				}
				if sf == 2 && sw == 2 { // message
					if msg, err := sr.readBytes(); err == nil {
						sp.Status.Message = string(msg)
					}
				} else if sf == 3 && sw == 0 { // code
					if code, err := sr.readVarint(); err == nil {
						sp.Status.Code = int(code)
					}
				} else if err := sr.skip(sw); err != nil {
					break
				}
			}
		default:
			if err := r.skip(wireType); err != nil {
				return sp, err
			}
		}
	}
	return sp, nil
}

func decodeOTLPKeyValueProto(data []byte) (otlpKeyValue, error) {
	var kv otlpKeyValue
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return kv, err
		}
		switch {
		case fieldNum == 1 && wireType == 2:
			raw, err := r.readBytes()
			if err != nil {
				return kv, err
			}
			kv.Key = string(raw)
		case fieldNum == 2 && wireType == 2:
			raw, err := r.readBytes()
			if err != nil {
				return kv, err
			}
			val, err := decodeOTLPAnyValueProto(raw)
			if err != nil {
				return kv, err
			}
			kv.Value = val
		default:
			if err := r.skip(wireType); err != nil {
				return kv, err
			}
		}
	}
	return kv, nil
}

func decodeOTLPAnyValueProto(data []byte) (otlpAnyValue, error) {
	var av otlpAnyValue
	r := &protoReader{buf: data}
	for !r.eof() {
		fieldNum, wireType, err := r.readTag()
		if err != nil {
			return av, err
		}
		switch {
		case fieldNum == 1 && wireType == 2: // string_value
			raw, err := r.readBytes()
			if err != nil {
				return av, err
			}
			av.StringValue = string(raw)
		case fieldNum == 2 && wireType == 0: // bool_value
			v, err := r.readVarint()
			if err != nil {
				return av, err
			}
			if v != 0 {
				av.StringValue = "true"
			} else {
				av.StringValue = "false"
			}
		case fieldNum == 3 && wireType == 0: // int_value
			v, err := r.readVarint()
			if err != nil {
				return av, err
			}
			av.IntValue = int64(v)
		case fieldNum == 4 && wireType == 1: // double_value
			v, err := r.readFixed64()
			if err != nil {
				return av, err
			}
			av.StringValue = strconv.FormatFloat(math.Float64frombits(v), 'f', -1, 64)
		default:
			if err := r.skip(wireType); err != nil {
				return av, err
			}
		}
	}
	return av, nil
}
