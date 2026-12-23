package ingest

import (
	"regexp"
	"strings"
)

var (
	uuidPattern   = regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)
	numSegRegex   = regexp.MustCompile(`^[0-9]+$`)
	hexSegRegex   = regexp.MustCompile(`(?i)^[0-9a-f]{16,}$`)
	sqlTableExpr  = regexp.MustCompile(`(?i)\b(?:FROM|INTO|UPDATE|JOIN)\s+["` + "`" + `]?([a-zA-Z0-9_.\-]+)["` + "`" + `]?`)
	emailPattern  = regexp.MustCompile(`(?i)[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}`)
	jwtPattern    = regexp.MustCompile(`eyJ[a-zA-Z0-9_\-]{8,}\.eyJ[a-zA-Z0-9_\-]{8,}\.[a-zA-Z0-9_\-]{8,}`)
	secretPattern = regexp.MustCompile(`(?i)\b(?:sk_live_|sk_test_|pk_live_|ghp_|gho_|glpat-|xox[baprs]-|AKIA[0-9A-Z]{16}|nat_[0-9a-f]{16,})[a-zA-Z0-9_\-]*`)
	phonePattern  = regexp.MustCompile(`(?:\+[1-9][0-9\-\s]{7,15}[0-9])`)
)

// ScrubPII redacts emails, JWTs, known API key prefixes, and international phone numbers
// so sensitive data from trace attributes never enters topology labels or storage.
func ScrubPII(raw string) string {
	s := jwtPattern.ReplaceAllString(raw, "<jwt>")
	s = secretPattern.ReplaceAllString(s, "<redacted>")
	s = emailPattern.ReplaceAllString(s, "<email>")
	s = phonePattern.ReplaceAllString(s, "<phone>")
	return s
}

// NormalizeRedisKey collapses high-cardinality Redis keys into logical cache prefixes
// (e.g. "a-service-cache:12345" -> "a-service-cache:*", "user:550e8400-..." -> "user:*").
func NormalizeRedisKey(raw string) string {
	key := strings.TrimSpace(raw)
	if key == "" {
		return "default-cache"
	}
	// Strip leading command verb if a full Redis command statement was passed (e.g. "GET a-service-cache:42").
	fields := strings.Fields(key)
	if len(fields) >= 2 && isRedisCommand(fields[0]) {
		key = fields[1]
	}
	key = strings.Trim(key, `"'`)
	key = ScrubPII(key)

	sep := ":"
	if !strings.Contains(key, ":") && strings.Contains(key, "/") {
		sep = "/"
	}
	parts := strings.Split(key, sep)
	if len(parts) == 1 {
		return uuidPattern.ReplaceAllString(key, "*")
	}
	normalized := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			continue
		}
		if uuidPattern.MatchString(p) || numSegRegex.MatchString(p) || hexSegRegex.MatchString(p) ||
			strings.Contains(p, "<email>") || strings.Contains(p, "<jwt>") ||
			strings.Contains(p, "<redacted>") || strings.Contains(p, "<phone>") {
			normalized = append(normalized, "*")
		} else {
			normalized = append(normalized, p)
		}
	}
	if len(normalized) == 0 {
		return "default-cache"
	}
	// Keep at most 2 meaningful prefix segments and collapse adjacent wildcards.
	if len(normalized) > 2 {
		normalized = append(normalized[:2], "*")
	}
	deduped := make([]string, 0, len(normalized))
	for _, seg := range normalized {
		if seg == "*" && len(deduped) > 0 && deduped[len(deduped)-1] == "*" {
			continue
		}
		deduped = append(deduped, seg)
	}
	return strings.Join(deduped, sep)
}

func isRedisCommand(word string) bool {
	switch strings.ToUpper(word) {
	case "GET", "SET", "SETEX", "PSETEX", "DEL", "EXISTS", "EXPIRE", "TTL",
		"HGET", "HSET", "HGETALL", "HDEL", "LPUSH", "RPUSH", "LPOP", "RPOP",
		"SADD", "SREM", "SMEMBERS", "ZADD", "ZRANGE", "INCR", "DECR", "MGET":
		return true
	default:
		return false
	}
}

// ExtractSQLTable extracts the primary table name from a SQL statement (fallback when db.collection.name is absent).
func ExtractSQLTable(statement string) string {
	m := sqlTableExpr.FindStringSubmatch(statement)
	if len(m) < 2 {
		return ""
	}
	table := strings.Trim(m[1], `"`+"`[]")
	// Strip schema prefix like "public.orders" -> "orders" while keeping readability.
	if idx := strings.LastIndex(table, "."); idx >= 0 && idx+1 < len(table) {
		table = table[idx+1:]
	}
	return table
}

// NormalizeHTTPRoute collapses numeric, UUID, and PII path segments ("/api/orders/42/items" -> "/api/orders/:id/items").
func NormalizeHTTPRoute(raw string) string {
	route := strings.TrimSpace(raw)
	if idx := strings.IndexByte(route, '?'); idx >= 0 {
		route = route[:idx]
	}
	if route == "" {
		return "/"
	}
	route = ScrubPII(route)
	parts := strings.Split(route, "/")
	for i, p := range parts {
		if p == "" {
			continue
		}
		switch {
		case p == "<email>":
			parts[i] = ":email"
		case p == "<phone>":
			parts[i] = ":phone"
		case p == "<jwt>" || p == "<redacted>":
			parts[i] = ":redacted"
		case uuidPattern.MatchString(p) || numSegRegex.MatchString(p) || hexSegRegex.MatchString(p):
			parts[i] = ":id"
		}
	}
	return strings.Join(parts, "/")
}

// SlugifyID creates a deterministic lowercase identifier from a human-readable name.
func SlugifyID(parts ...string) string {
	cleaned := make([]string, 0, len(parts))
	for _, p := range parts {
		s := strings.ToLower(strings.TrimSpace(p))
		s = strings.ReplaceAll(s, " ", "-")
		if s != "" {
			cleaned = append(cleaned, s)
		}
	}
	return strings.Join(cleaned, ":")
}
