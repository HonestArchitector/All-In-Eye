package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/mcp"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func main() {
	urlFlag := flag.String("url", envOrDefault("AINE_URL", os.Getenv("ATLAS_URL")), "All In Eye HTTP API base URL (e.g. http://localhost:8080). If empty, reads directly from -db.")
	tokenFlag := flag.String("token", os.Getenv("AINE_TOKEN"), "Optional Bearer token for authenticated All In Eye HTTP API")
	workspaceFlag := flag.String("workspace", os.Getenv("AINE_WORKSPACE"), "Optional workspace ID sent via X-Atlas-Workspace header")
	dbPath := flag.String("db", envOrDefault("AINE_DB", envOrDefault("ATLAS_DB", "./data/aine.db")), "SQLite path or PostgreSQL DSN (postgres://...) when -url is not set")
	flag.Parse()

	// MCP uses stdout exclusively for JSON-RPC frames; send diagnostics to stderr.
	log.SetOutput(os.Stderr)

	var source mcp.DataSource
	if *urlFlag != "" {
		httpSrc := mcp.NewHTTPSource(*urlFlag)
		httpSrc.Token = *tokenFlag
		httpSrc.Workspace = *workspaceFlag
		source = httpSrc
	} else {
		repo, err := store.Open(*dbPath)
		if err != nil {
			log.Fatalf("aine-mcp: failed to open store %s: %v", *dbPath, err)
		}
		defer func() { _ = repo.Close() }()
		source = &mcp.RepoSource{Repo: repo}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	srv := mcp.NewServer(source)
	if err := srv.ServeStdio(ctx, os.Stdin, os.Stdout); err != nil && ctx.Err() == nil {
		log.Fatalf("aine-mcp: stdio error: %v", err)
	}
}

func envOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
