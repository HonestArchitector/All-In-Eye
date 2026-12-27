package ingest

import (
	"net/netip"
	"regexp"
	"strings"
)

var (
	uuidPattern        = regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)
	numSegRegex        = regexp.MustCompile(`^[0-9]+$`)
	hexSegRegex        = regexp.MustCompile(`(?i)^[0-9a-f]{16,}$`)
	sqlTableExpr       = regexp.MustCompile(`(?i)\b(?:FROM|INTO|UPDATE|JOIN|USING)\s+(?:ONLY\s+)?(["` + "`" + `\[]?[a-zA-Z0-9_\-$]+["` + "`" + `\]]?(?:\s*\.\s*["` + "`" + `\[]?[a-zA-Z0-9_\-$]+["` + "`" + `\]]?){0,2})`)
	sqlCTEHeadExpr     = regexp.MustCompile(`(?i)\bWITH\s+(?:RECURSIVE\s+)?["` + "`" + `\[]?([a-zA-Z_][a-zA-Z0-9_$]*)["` + "`" + `\]]?\s*(?:\([^)]*\)\s*)?AS\s*\(`)
	sqlCTENextExpr     = regexp.MustCompile(`(?i),\s*["` + "`" + `\[]?([a-zA-Z_][a-zA-Z0-9_$]*)["` + "`" + `\]]?\s*(?:\([^)]*\)\s*)?AS\s*\(`)
	sqlLeadingVerbExpr = regexp.MustCompile(`(?i)^\s*(SELECT|INSERT|UPDATE|DELETE)\b`)
	sqlMainVerbExpr    = regexp.MustCompile(`(?i)\b(SELECT|INSERT|UPDATE|DELETE)\b`)
	sqlStringLitRegex  = regexp.MustCompile(`'(?:''|\\.|[^'\\])*'`)
	sqlCmpNumRegex     = regexp.MustCompile(`([=<>]\s*)-?\d+(?:\.\d+)?\b`)
	sqlListRegex       = regexp.MustCompile(`(?i)\b(?:IN|VALUES)\s*\([^)]*\)`)
	sqlNumTokenRegex   = regexp.MustCompile(`-?\d+(?:\.\d+)?\b`)
	privateKeyPattern  = regexp.MustCompile(`(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----`)
	dsnCredPattern     = regexp.MustCompile(`(?i)\b([a-z][a-z0-9+.-]*://[^/\s:@]*):([^/?#\s]+)@`)
	jwtPattern         = regexp.MustCompile(`eyJ[a-zA-Z0-9_\-]{8,}\.eyJ[a-zA-Z0-9_\-]{8,}\.[a-zA-Z0-9_\-]{8,}`)
	authHeaderPattern  = regexp.MustCompile(`(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}`)
	authFieldPattern   = regexp.MustCompile(`(?i)\b(authorization\s*:\s*)([^\r\n]+)`)
	cookieFieldPattern = regexp.MustCompile(`(?i)\b((?:set-)?cookie\s*:\s*)([^\r\n]+)`)
	secretPattern      = regexp.MustCompile(`\b(?:(?i:sk_live_|sk_test_|pk_live_|sk-proj-|sk-ant-|ghp_|gho_|gh[usr]_|glpat-|xox[baprs]-|xapp-|nat_[0-9a-f]{16,})|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{16,})[a-zA-Z0-9_.\-]*`)
	kvSecretPattern    = regexp.MustCompile(`(?i)\b(password|passwd|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|token)(["']?)\s*([=:])\s*(?:"[^"]*"|'[^']*'|[^\s"'&,;}{]+)`)
	emailPattern       = regexp.MustCompile(`(?i)[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}`)
	snilsPattern       = regexp.MustCompile(`\b\d{3}-\d{3}-\d{3}[\s-]\d{2}\b`)
	innPattern         = regexp.MustCompile(`(?i)(^|[^a-zA-Zа-яА-ЯёЁ0-9_])(?:инн|inn)\s*[:=#]?\s*\d{10}(?:\d{2})?\b`)
	panCandidateRegex  = regexp.MustCompile(`\b[0-9][0-9 \-]{11,22}[0-9]\b`)
	phonePattern       = regexp.MustCompile(`(?:\+[1-9](?:[\s\-]?\(?\d{2,4}\)?)?[0-9\-\s]{5,15}[0-9]|\b[78][\s\-]?\(?9\d{2}\)?[\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2}\b)`)
	ipv4Pattern        = regexp.MustCompile(`\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b`)
	ipv6CandidateRegex = regexp.MustCompile(`[0-9a-fA-F:]{2,39}`)
)

// ScrubPII redacts private keys, DSN passwords, JWTs, Authorization headers, API keys,
// key-value secrets, emails, RU SNILS/INN, Luhn-validated payment PANs, phone numbers,
// and IPv4/IPv6 addresses so sensitive data never enters topology labels or storage.
func ScrubPII(raw string) string {
	if raw == "" {
		return ""
	}
	s := privateKeyPattern.ReplaceAllString(raw, "<private_key>")
	s = dsnCredPattern.ReplaceAllString(s, "${1}:<redacted>@")
	s = jwtPattern.ReplaceAllString(s, "<jwt>")
	s = authHeaderPattern.ReplaceAllString(s, "${1} <redacted>")
	s = authFieldPattern.ReplaceAllStringFunc(s, func(match string) string {
		if strings.Contains(match, "<redacted>") || strings.Contains(match, "<jwt>") {
			return match
		}
		parts := authFieldPattern.FindStringSubmatch(match)
		if len(parts) < 3 {
			return match
		}
		return parts[1] + "<redacted>"
	})
	s = cookieFieldPattern.ReplaceAllString(s, "${1}<redacted>")
	s = secretPattern.ReplaceAllString(s, "<redacted>")
	s = kvSecretPattern.ReplaceAllString(s, "${1}${2}${3}<redacted>")
	s = emailPattern.ReplaceAllString(s, "<email>")
	s = snilsPattern.ReplaceAllString(s, "<snils>")
	s = innPattern.ReplaceAllString(s, "${1}<inn>")
	s = panCandidateRegex.ReplaceAllStringFunc(s, func(tok string) string {
		if isLikelyPAN(tok) {
			return "<pan>"
		}
		return tok
	})
	s = phonePattern.ReplaceAllString(s, "<phone>")
	s = ipv4Pattern.ReplaceAllString(s, "<ip>")
	s = ipv6CandidateRegex.ReplaceAllStringFunc(s, func(tok string) string {
		if strings.Count(tok, ":") < 2 {
			return tok
		}
		if addr, err := netip.ParseAddr(tok); err == nil && addr.Is6() {
			return "<ip>"
		}
		return tok
	})
	return s
}

func isLikelyPAN(tok string) bool {
	digits := make([]byte, 0, len(tok))
	for i := 0; i < len(tok); i++ {
		c := tok[i]
		if c == ' ' || c == '-' {
			continue
		}
		if c < '0' || c > '9' {
			return false
		}
		digits = append(digits, c)
	}
	n := len(digits)
	if n < 13 || n > 19 {
		return false
	}
	ds := string(digits)
	if !hasValidIINPrefix(ds) {
		return false
	}
	return passesLuhn(ds)
}

func hasValidIINPrefix(digits string) bool {
	if len(digits) < 4 {
		return false
	}
	p2 := (digits[0]-'0')*10 + (digits[1] - '0')
	p4 := int(p2)*100 + int(digits[2]-'0')*10 + int(digits[3]-'0')
	switch {
	case digits[0] == '4': // Visa
		return true
	case p2 >= 51 && p2 <= 55: // Mastercard
		return true
	case p4 >= 2221 && p4 <= 2720: // Mastercard 2-series
		return true
	case p2 == 34 || p2 == 37: // Amex
		return true
	case p4 == 6011 || p2 == 65: // Discover
		return true
	case p4 >= 2200 && p4 <= 2204: // Mir
		return true
	case p2 == 62: // UnionPay
		return true
	default:
		return false
	}
}

func passesLuhn(digits string) bool {
	sum := 0
	alt := false
	for i := len(digits) - 1; i >= 0; i-- {
		d := int(digits[i] - '0')
		if alt {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		alt = !alt
	}
	return sum%10 == 0
}

// SanitizeSQLStatement masks string and numeric literals in SQL queries while preserving
// statement structure, operations, and table/column identifiers.
func SanitizeSQLStatement(raw string) string {
	if raw == "" {
		return ""
	}
	s := sqlStringLitRegex.ReplaceAllString(raw, "'?'")
	s = sqlCmpNumRegex.ReplaceAllString(s, "${1}?")
	s = sqlListRegex.ReplaceAllStringFunc(s, func(group string) string {
		openIdx := strings.IndexByte(group, '(')
		if openIdx < 0 {
			return group
		}
		return group[:openIdx] + sqlNumTokenRegex.ReplaceAllString(group[openIdx:], "?")
	})
	return s
}

// StripURLQuery removes query parameters from a URL string.
func StripURLQuery(raw string) string {
	if idx := strings.IndexByte(raw, '?'); idx >= 0 {
		return raw[:idx]
	}
	return raw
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
			strings.Contains(p, "<redacted>") || strings.Contains(p, "<phone>") ||
			strings.Contains(p, "<pan>") || strings.Contains(p, "<ip>") ||
			strings.Contains(p, "<snils>") || strings.Contains(p, "<inn>") ||
			strings.Contains(p, "<private_key>") {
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

const maxExtractedSQLTables = 16

// NormalizeSQLTableName cleans a SQL table reference while preserving non-public schema prefixes
// (e.g. "public.orders" -> "orders", `"auth"."users"` -> "auth.users", "cat.billing.users" -> "billing.users").
// Returns "" for SQL keyword/function noise tokens.
func NormalizeSQLTableName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	parts := strings.Split(s, ".")
	cleaned := make([]string, 0, len(parts))
	for _, p := range parts {
		seg := strings.TrimSpace(p)
		seg = strings.Trim(seg, `"`+"`[]'")
		seg = strings.TrimSpace(seg)
		if seg != "" {
			cleaned = append(cleaned, seg)
		}
	}
	if len(cleaned) == 0 {
		return ""
	}
	if len(cleaned) > 2 {
		cleaned = cleaned[len(cleaned)-2:]
	}
	tablePart := strings.ToLower(cleaned[len(cleaned)-1])
	switch tablePart {
	case "select", "lateral", "unnest", "values", "generate_series",
		"json_each", "jsonb_each", "dual", "set", "only", "where",
		"table", "null", "true", "false":
		return ""
	}
	if len(cleaned) == 2 && strings.EqualFold(cleaned[0], "public") {
		return cleaned[1]
	}
	return strings.Join(cleaned, ".")
}

func extractSQLCTENames(statement string) map[string]bool {
	ctes := make(map[string]bool)
	if !strings.Contains(strings.ToUpper(statement), "WITH") {
		return ctes
	}
	for _, m := range sqlCTEHeadExpr.FindAllStringSubmatch(statement, -1) {
		if len(m) >= 2 {
			ctes[strings.ToLower(m[1])] = true
		}
	}
	if len(ctes) == 0 {
		return ctes
	}
	// Only scan ", <name> AS (" when the statement actually starts a WITH clause.
	for _, m := range sqlCTENextExpr.FindAllStringSubmatch(statement, -1) {
		if len(m) >= 2 {
			ctes[strings.ToLower(m[1])] = true
		}
	}
	return ctes
}

// ExtractSQLTables extracts all distinct table references from a SQL statement in appearance order,
// preserving non-public schema prefixes and skipping CTE aliases and keyword noise.
func ExtractSQLTables(statement string) []string {
	if strings.TrimSpace(statement) == "" {
		return nil
	}
	// Mask string literals so words like "FROM foo" inside quotes are ignored.
	cleaned := sqlStringLitRegex.ReplaceAllString(statement, "''")
	ctes := extractSQLCTENames(cleaned)
	matches := sqlTableExpr.FindAllStringSubmatch(cleaned, -1)
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(matches))
	out := make([]string, 0, min(len(matches), maxExtractedSQLTables))
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		norm := NormalizeSQLTableName(m[1])
		if norm == "" {
			continue
		}
		key := strings.ToLower(norm)
		if ctes[key] || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, norm)
		if len(out) >= maxExtractedSQLTables {
			break
		}
	}
	return out
}

// ExtractSQLStatementVerb returns the main DML verb ("SELECT", "INSERT", "UPDATE", "DELETE")
// of a SQL statement, skipping leading WITH ... AS (...) CTE definitions when present.
func ExtractSQLStatementVerb(statement string) string {
	s := strings.TrimSpace(statement)
	if s == "" {
		return ""
	}
	if m := sqlLeadingVerbExpr.FindStringSubmatch(s); len(m) >= 2 {
		return strings.ToUpper(m[1])
	}
	upper := strings.ToUpper(s)
	if strings.HasPrefix(upper, "WITH ") || strings.HasPrefix(upper, "WITH\t") || strings.HasPrefix(upper, "WITH\n") {
		// Walk parenthesis depth to find the end of the last CTE AS (...), then read the next verb.
		pos := 0
		for {
			asIdx := strings.Index(upper[pos:], "AS")
			if asIdx < 0 {
				break
			}
			afterAS := pos + asIdx + 2
			for afterAS < len(s) && (s[afterAS] == ' ' || s[afterAS] == '\t' || s[afterAS] == '\n' || s[afterAS] == '\r') {
				afterAS++
			}
			if afterAS >= len(s) || s[afterAS] != '(' {
				pos = afterAS
				continue
			}
			depth := 0
			endParen := -1
			for i := afterAS; i < len(s); i++ {
				switch s[i] {
				case '(':
					depth++
				case ')':
					depth--
					if depth == 0 {
						endParen = i
					}
				}
				if endParen >= 0 {
					break
				}
			}
			if endParen < 0 {
				break
			}
			after := endParen + 1
			for after < len(s) && (s[after] == ' ' || s[after] == '\t' || s[after] == '\n' || s[after] == '\r') {
				after++
			}
			if after < len(s) && s[after] == ',' {
				pos = after + 1
				continue
			}
			if m := sqlMainVerbExpr.FindStringSubmatch(s[after:]); len(m) >= 2 {
				return strings.ToUpper(m[1])
			}
			break
		}
	}
	return ""
}

// ExtractSQLTable extracts the primary table name from a SQL statement (fallback when db.collection.name is absent).
func ExtractSQLTable(statement string) string {
	tables := ExtractSQLTables(statement)
	if len(tables) == 0 {
		return ""
	}
	return tables[0]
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
		case p == "<jwt>" || p == "<redacted>" || p == "<pan>" || p == "<ip>" || p == "<snils>" || p == "<inn>" || p == "<private_key>":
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
