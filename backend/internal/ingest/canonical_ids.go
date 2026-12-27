package ingest

import (
	"fmt"
	"net"
	"net/netip"
	"strings"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// CanonicalResourceID creates a unified resource identifier shared by OTLP and pull scrapers.
func CanonicalResourceID(containerID, resourceName string) string {
	return SlugifyID("res", containerID, resourceName)
}

// NormalizeInfraHost normalizes an infrastructure hostname for deterministic container IDs.
// It strips ports and K8s cluster suffixes, and returns "" for IP literals, localhost,
// PII-redacted tokens, or generic canonical aliases (e.g. "postgres", "db").
func NormalizeInfraHost(rawHost string, kind domain.ContainerKind) string {
	h := strings.TrimSpace(rawHost)
	if h == "" {
		return ""
	}
	if hostPart, _, err := net.SplitHostPort(h); err == nil {
		h = hostPart
	}
	h = strings.Trim(h, "[]")
	h = strings.TrimSpace(h)
	if h == "" {
		return ""
	}
	if _, err := netip.ParseAddr(h); err == nil {
		return ""
	}
	h = normalizePeerServiceName(h)
	h = ScrubPII(h)
	if h == "" || strings.Contains(h, "<ip>") || strings.Contains(h, "<redacted>") {
		return ""
	}
	h = strings.ToLower(strings.TrimSpace(h))
	if h == "localhost" || isCanonicalContainerAlias(h, kind) {
		return ""
	}
	return h
}

// NormalizeDBName normalizes a logical database name for deterministic container IDs.
func NormalizeDBName(rawDB string, kind domain.ContainerKind) string {
	_ = kind
	db := strings.TrimSpace(rawDB)
	db = strings.Trim(db, `"'`+"`")
	db = ScrubPII(db)
	if db == "" || strings.Contains(db, "<redacted>") || strings.Contains(db, "<ip>") {
		return ""
	}
	lower := strings.ToLower(db)
	if lower == "default" || lower == "public" {
		return ""
	}
	return lower
}

// CanonicalDBContainer returns a deterministic container ID and display name for a database,
// ensuring OTLP spans and pull scrapers targeting the same host/database converge on one node
// while distinct database instances stay separated.
func CanonicalDBContainer(kind domain.ContainerKind, targetName, rawHost, rawDB string) (id string, displayName string) {
	host := NormalizeInfraHost(rawHost, kind)
	db := NormalizeDBName(rawDB, kind)
	if host == "" && (strings.EqualFold(db, string(kind)) || strings.EqualFold(db, "postgresql")) {
		db = ""
	}
	baseName := formatDisplayName(string(kind), kind)
	trimmedTarget := strings.TrimSpace(targetName)
	if kind == domain.ContainerOther && trimmedTarget != "" {
		baseName = trimmedTarget
	}

	switch {
	case host != "" && db != "" && !strings.EqualFold(host, db):
		id = SlugifyID("container", string(kind), host, db)
	case host != "":
		id = SlugifyID("container", string(kind), host)
	case db != "":
		id = SlugifyID("container", string(kind), db)
	case trimmedTarget != "" && !isCanonicalContainerAlias(trimmedTarget, kind):
		id = SlugifyID("container", trimmedTarget)
	default:
		id = SlugifyID("container", string(kind))
	}

	switch {
	case trimmedTarget != "" && !isCanonicalContainerAlias(trimmedTarget, kind):
		displayName = trimmedTarget
	case host != "" && db != "" && !strings.EqualFold(host, db):
		displayName = fmt.Sprintf("%s (%s/%s)", baseName, host, db)
	case host != "":
		displayName = fmt.Sprintf("%s (%s)", baseName, host)
	case db != "":
		displayName = fmt.Sprintf("%s (%s)", baseName, db)
	default:
		displayName = baseName
	}
	return id, displayName
}

// CanonicalBrokerOrCacheContainer returns a deterministic container ID and display name
// for message brokers and caches shared identically between OTLP and pull scrapers.
func CanonicalBrokerOrCacheContainer(kind domain.ContainerKind, targetName string) (id string, displayName string) {
	trimmed := strings.TrimSpace(targetName)
	if trimmed == "" || isCanonicalContainerAlias(trimmed, kind) {
		return SlugifyID("container", string(kind)), formatDisplayName(string(kind), kind)
	}
	return SlugifyID("container", trimmed), trimmed
}
