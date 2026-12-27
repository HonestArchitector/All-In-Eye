package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/api"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/config"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/netguard"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/telemetry"
)

const leaderLockKey int64 = 7861746173 // "natas" deterministic advisory lock key for HA scrapers/retention

func main() {
	addr := flag.String("addr", firstEnv(":8080", "AINE_ADDR", "ATLAS_ADDR"), "HTTP listen address")
	grpcAddr := flag.String("grpc-addr", firstEnv("", "AINE_GRPC_ADDR", "ATLAS_GRPC_ADDR"), "Optional OTLP/gRPC (h2c) listen address, e.g. :4317")
	metricsAddr := flag.String("metrics-addr", firstEnv("", "AINE_METRICS_ADDR", "ATLAS_METRICS_ADDR"), "Optional internal Prometheus /metrics listen address, e.g. :9090")
	dbPath := flag.String("db", firstEnv("./data/aine.db", "AINE_DB", "ATLAS_DB"), "Database path (SQLite) or PostgreSQL DSN (postgres://...)")
	composePath := flag.String("compose", firstEnv("", "AINE_COMPOSE", "ATLAS_COMPOSE"), "Optional docker-compose.yml to ingest on startup")
	configPath := flag.String("config", firstEnv("", "AINE_CONFIG", "ATLAS_CONFIG"), "Optional aine.yaml config file for infrastructure pull scrapers & security")
	demoEnv := firstEnv("", "AINE_DEMO", "ATLAS_DEMO")
	seedDemo := flag.Bool("demo", demoEnv == "1" || demoEnv == "true", "Seed demo topology on startup if database is empty")
	playgroundEnv := strings.TrimSpace(firstEnv("", "AINE_PLAYGROUND"))
	playgroundFlag := flag.Bool("playground", playgroundEnv == "1" || strings.EqualFold(playgroundEnv, "true"), "Run in strict read-only public playground mode with 4 embedded showcase workspaces and zero outbound connections")
	exportStaticPlayground := flag.String("export-static-playground", "", "Export deterministic static read-only playground JSON & SVG bundle to the given directory and exit")
	genOTLPTarget := flag.String("generate-demo-otlp", firstEnv("", "AINE_GENERATE_DEMO_OTLP", "ATLAS_GENERATE_DEMO_OTLP"), "Run as a demo OTLP/HTTP trace generator targeting the given /v1/traces URL")
	genInterval := flag.Duration("generate-interval", 5*time.Second, "Interval between demo OTLP batches when -generate-demo-otlp is set")
	flag.Parse()

	dbExplicit := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "db" {
			dbExplicit = true
		}
	})
	dbEnvSet := strings.TrimSpace(firstEnv("", "AINE_DB", "ATLAS_DB")) != ""

	logger := initLogger()

	if *exportStaticPlayground != "" {
		if err := api.ExportStaticPlayground(context.Background(), *exportStaticPlayground); err != nil {
			logger.Error("failed to export static playground bundle", "dir", *exportStaticPlayground, "error", err)
			os.Exit(1)
		}
		logger.Info("exported static playground bundle",
			"dir", *exportStaticPlayground,
			"workspaces", len(ingest.PlaygroundWorkspaces),
		)
		return
	}

	if *genOTLPTarget != "" {
		runDemoOTLPGenerator(logger, *genOTLPTarget, *genInterval)
		return
	}

	var cfg config.AtlasConfig
	if *configPath != "" {
		loaded, err := config.LoadFile(*configPath)
		if err != nil {
			logger.Error("failed to load config", "path", *configPath, "error", err)
			os.Exit(1)
		}
		cfg = loaded
	}

	playgroundMode := *playgroundFlag || cfg.Playground
	if playgroundMode && !dbExplicit && !dbEnvSet {
		*dbPath = ":memory:"
	} else if playgroundMode && strings.TrimSpace(*dbPath) != ":memory:" {
		logger.Warn("playground mode running with explicit persistent database instead of ephemeral :memory:", "db", redactDSN(*dbPath))
	}

	repo, err := store.Open(*dbPath)
	if err != nil {
		logger.Error("failed to open store", "error", err)
		os.Exit(1)
	}
	defer func() { _ = repo.Close() }()

	ctx := context.Background()

	if len(cfg.Identity.ServiceAliases) > 0 {
		if aliasAware, ok := repo.(interface{ SetServiceAliases(map[string]string) }); ok {
			aliasAware.SetServiceAliases(cfg.Identity.ServiceAliases)
			logger.Info("configured service identity aliases", "count", len(cfg.Identity.ServiceAliases))
		}
	}

	if !playgroundMode {
		if *composePath != "" {
			raw, err := os.ReadFile(*composePath)
			if err != nil {
				logger.Error("failed to read compose file", "path", *composePath, "error", err)
				os.Exit(1)
			}
			batch, err := ingest.ParseCompose(raw)
			if err != nil {
				logger.Error("failed to parse compose file", "path", *composePath, "error", err)
				os.Exit(1)
			}
			if err := repo.ApplyBatch(ctx, batch); err != nil {
				logger.Error("failed to apply compose batch", "error", err)
				os.Exit(1)
			}
			logger.Info("ingested docker-compose", "path", *composePath)
		} else if *seedDemo {
			demoWS := domain.Workspace{
				ID:          "demo",
				Name:        "Interactive Demo",
				Description: "Isolated sample architecture and live telemetry workspace",
			}
			if err := repo.CreateWorkspace(ctx, demoWS); err != nil && !errors.Is(err, store.ErrConflict) {
				logger.Error("failed to create demo workspace", "error", err)
				os.Exit(1)
			}
			demoCtx := store.WithWorkspace(ctx, demoWS.ID)
			topo, err := repo.GetTopology(demoCtx)
			if err == nil && len(topo.Services) == 0 && len(topo.Containers) == 0 {
				batch, snapshots := ingest.DemoSeed()
				if err := repo.ApplyBatch(demoCtx, batch); err != nil {
					logger.Error("failed to seed demo topology", "error", err)
					os.Exit(1)
				}
				for _, snap := range snapshots {
					if err := repo.SaveSnapshot(demoCtx, snap); err != nil {
						logger.Error("failed to seed demo snapshot", "error", err)
						os.Exit(1)
					}
				}
				_ = repo.SaveUserFlow(demoCtx, domain.UserFlow{
					ID:          "flow-order-checkout",
					Name:        "Order Checkout Flow",
					Description: "End-to-end Transactional Outbox -> Kafka -> Inbox fulfillment path.",
					Steps: []domain.UserFlowStep{
						{Order: 1, NodeID: "svc:service-a", EdgeID: "edge:svc:service-a:res:container:postgres:transaction-outbox", Title: "Create Order & Write Outbox", Note: "Service A persists order + outbox event in PostgreSQL."},
						{Order: 2, NodeID: "res:container:postgres:transaction-outbox", EdgeID: "edge:svc:service-a:res:container:kafka:order-1", Title: "Relay Outbox to Kafka", Note: "OutboxRelay publishes event to Order 1 topic."},
						{Order: 3, NodeID: "res:container:kafka:order-1", EdgeID: "edge:res:container:kafka:order-1:svc:service-b", Title: "Consume in Fulfillment", Note: "Service B consumes Order 1 from Kafka."},
						{Order: 4, NodeID: "svc:service-b", EdgeID: "edge:svc:service-b:res:container:postgres:transaction-inbox", Title: "Idempotent Inbox Write", Note: "Service B records message in Transaction Inbox."},
					},
					UpdatedAt: time.Now().UTC(),
				})
				logger.Info("seeded demo topology", "workspace", demoWS.ID, "services", len(batch.Services))
			}
		}
	}

	apiSrv := api.NewServer(repo)
	if playgroundMode {
		apiSrv.SetPlaygroundMode(true)
	}

	if localEnv := strings.TrimSpace(firstEnv("", "AINE_LOCAL_AUTH")); localEnv != "" {
		enabled := localEnv == "1" || strings.EqualFold(localEnv, "true")
		cfg.Auth.LocalAuth.Enabled = enabled
		if enabled && !cfg.Auth.Enabled {
			cfg.Auth.Enabled = true
		}
	}

	if *configPath != "" || cfg.Auth.Enabled || len(cfg.Auth.TrustedProxyCIDRs) > 0 {
		if cfg.Auth.Enabled {
			if err := cfg.Auth.Validate(); err != nil {
				logger.Error("invalid auth configuration; refusing to start", "error", err)
				os.Exit(1)
			}
			if cfg.Auth.TrustedProxyHeaders && len(cfg.Auth.TrustedProxyCIDRs) == 0 {
				logger.Error("auth.trustedProxyHeaders requires non-empty auth.trustedProxyCidrs; refusing to start")
				os.Exit(1)
			}
			apiSrv.SetAuthenticator(auth.NewAuthenticator(cfg.Auth))
			apiSrv.SetLocalAuthEnabled(cfg.Auth.LocalAuth.Enabled)
			logger.Info("RBAC/SSO authentication enabled",
				"tokens", len(cfg.Auth.Tokens),
				"jwt", cfg.Auth.JWTSecret != "",
				"local_auth", cfg.Auth.LocalAuth.Enabled,
				"proxy_sso", cfg.Auth.TrustedProxyHeaders,
				"trusted_proxy_cidrs", len(cfg.Auth.TrustedProxyCIDRs),
			)
		} else if len(cfg.Auth.TrustedProxyCIDRs) > 0 {
			apiSrv.SetAuthenticator(auth.NewAuthenticator(cfg.Auth))
			logger.Info("trusted proxy CIDRs configured for client IP resolution (RBAC disabled)",
				"trusted_proxy_cidrs", len(cfg.Auth.TrustedProxyCIDRs),
			)
		}
	}

	if !cfg.Auth.Enabled && !playgroundMode && !isLoopbackListenAddr(*addr) {
		logger.Warn("WARN: auth is disabled on a non-loopback HTTP listen address; do not expose this instance to untrusted networks",
			"addr", *addr,
		)
	}

	storeRawLogs := cfg.Telemetry.StoreRawLogs
	if rawEnv := strings.TrimSpace(firstEnv("", "AINE_STORE_RAW_LOGS")); rawEnv != "" {
		storeRawLogs = rawEnv == "true" || rawEnv == "1"
	}
	apiSrv.SetTelemetryOptions(telemetry.Options{
		MaxTraces:        cfg.Telemetry.MaxTraces,
		MaxSpansPerTrace: cfg.Telemetry.MaxSpansPerTrace,
		MaxLogs:          cfg.Telemetry.MaxLogs,
		MaxErrorGroups:   cfg.Telemetry.MaxErrorGroups,
		StoreRawLogs:     storeRawLogs,
	})

	if playgroundMode {
		if err := ingest.SeedPlayground(
			ctx,
			repo,
			func(wsID string, spans []domain.TraceSpan) {
				apiSrv.RecordDemoTelemetry(wsID, spans, nil)
			},
			func(wsID string, logs []domain.LogRecord) {
				apiSrv.RecordDemoTelemetry(wsID, nil, logs)
			},
		); err != nil {
			logger.Error("failed to seed playground showcase workspaces", "error", err)
			os.Exit(1)
		}
		logger.Info("playground mode enabled",
			"read_only", true,
			"zero_outbound", true,
			"workspaces", len(ingest.PlaygroundWorkspaces),
			"db", redactDSN(*dbPath),
		)
	} else if *seedDemo && *composePath == "" {
		apiSrv.SeedDemoTelemetry("demo")
	}

	rateLimitRPS := cfg.Security.RateLimitRPS
	rateLimitBurst := cfg.Security.RateLimitBurst
	if playgroundMode && rateLimitRPS <= 0 {
		rateLimitRPS = 15
		rateLimitBurst = 40
	}
	apiSrv.SetSecurityOptions(api.SecurityOptions{
		CORSAllowedOrigins:  cfg.Security.CORSAllowedOrigins,
		EmbedAllowedOrigins: cfg.Security.EmbedAllowedOrigins,
		RateLimitRPS:        rateLimitRPS,
		RateLimitBurst:      rateLimitBurst,
		OTLPRateLimitRPS:    cfg.Security.OTLPRateLimitRPS,
		OTLPRateLimitBurst:  cfg.Security.OTLPRateLimitBurst,
		Logger:              logger,
	})
	if !playgroundMode && len(cfg.Notifications.Webhooks) > 0 {
		apiSrv.SetNotifier(notify.NewDispatcherWithOptions(cfg.Notifications.Webhooks, notify.Options{
			AllowPrivateNetworks: cfg.Notifications.AllowPrivateWebhooks,
		}))
		logger.Info("configured notification webhooks", "count", len(cfg.Notifications.Webhooks), "allow_private", cfg.Notifications.AllowPrivateWebhooks)
	}
	if !playgroundMode {
		digestDay, dayErr := cfg.Notifications.Digest.ParseWeekday()
		if dayErr != nil {
			logger.Error("invalid digest weekday", "error", dayErr)
			os.Exit(1)
		}
		apiSrv.SetDigestOptions(api.DigestOptions{
			Enabled:          cfg.Notifications.Digest.Enabled,
			DayOfWeek:        digestDay,
			HourUTC:          cfg.Notifications.Digest.EffectiveHourUTC(),
			PublicBaseURL:    cfg.Notifications.Digest.PublicBaseURL,
			Workspaces:       cfg.Notifications.Digest.Workspaces,
			SkipIfNoChanges:  cfg.Notifications.Digest.SkipEmpty(),
			MaxAutoSnapshots: cfg.Notifications.Digest.EffectiveMaxAutoSnapshots(),
		})
	}
	configureEnterprise(apiSrv, cfg, logger)

	// Configure manual + Connect infrastructure onboarding and mandatory SSRF guard.
	connectEnabled := true
	if cfg.Connect.Enabled != nil {
		connectEnabled = *cfg.Connect.Enabled
	}
	if raw := strings.TrimSpace(firstEnv("", "AINE_CONNECT_ENABLED")); raw != "" {
		connectEnabled = raw == "1" || strings.EqualFold(raw, "true")
	}
	if playgroundMode {
		connectEnabled = false
	}
	connectAllowPrivate := cfg.Connect.AllowPrivateNetworks
	if raw := strings.TrimSpace(firstEnv("", "AINE_CONNECT_ALLOW_PRIVATE")); raw != "" {
		connectAllowPrivate = raw == "1" || strings.EqualFold(raw, "true")
	}
	rawCIDRs := cfg.Connect.AllowedCIDRs
	if raw := strings.TrimSpace(firstEnv("", "AINE_CONNECT_ALLOWED_CIDRS")); raw != "" {
		rawCIDRs = strings.Split(raw, ",")
	}
	allowedCIDRs, err := netguard.ParseCIDRs(rawCIDRs)
	if err != nil {
		logger.Error("invalid connect allowed CIDRs", "error", err)
		os.Exit(1)
	}
	connectKey := strings.TrimSpace(cfg.Connect.EncryptionKey)
	if raw := strings.TrimSpace(firstEnv("", "AINE_CONNECT_ENCRYPTION_KEY")); raw != "" {
		connectKey = raw
	}
	allowPlaintextSecrets := cfg.Connect.AllowPlaintextSecrets
	if raw := strings.TrimSpace(firstEnv("", "AINE_CONNECT_ALLOW_PLAINTEXT_SECRETS")); raw != "" {
		allowPlaintextSecrets = raw == "1" || strings.EqualFold(raw, "true")
	}
	var secretBox *netguard.SecretBox
	if playgroundMode {
		secretBox, err = netguard.NewSecretBox("", true)
		if err != nil {
			logger.Error("failed to initialize fallback secret box", "error", err)
			os.Exit(1)
		}
	} else if connectKey != "" {
		secretBox, err = netguard.NewSecretBox(connectKey, false)
		if err != nil {
			logger.Error("failed to initialize connect encryption key", "error", err)
			os.Exit(1)
		}
	} else if cfg.Auth.Enabled && !allowPlaintextSecrets {
		if connectEnabled {
			logger.Error("connect encryption key is required when auth is enabled; disabling + Connect (set connect.encryptionKey / AINE_CONNECT_ENCRYPTION_KEY or opt in with connect.allowPlaintextSecrets: true)")
		}
		connectEnabled = false
		secretBox, err = netguard.NewSecretBox("", true)
		if err != nil {
			logger.Error("failed to initialize fallback secret box", "error", err)
			os.Exit(1)
		}
	} else {
		secretBox, err = netguard.NewSecretBox("", true)
		if err != nil {
			logger.Error("failed to initialize connect secret box", "error", err)
			os.Exit(1)
		}
		if connectEnabled {
			logger.Warn("connect encryption key is not set; stored target passwords will use plaintext prefix")
		}
	}
	apiSrv.SetConnectOptions(api.ConnectOptions{
		Enabled: connectEnabled,
		Policy: netguard.Policy{
			AllowPrivateNetworks: connectAllowPrivate,
			AllowedCIDRs:         allowedCIDRs,
		},
		ProbeTimeout:           cfg.Connect.ParseProbeTimeout(),
		MaxTargetsPerWorkspace: cfg.Connect.MaxTargetsPerWorkspace,
		SecretBox:              secretBox,
	})
	logger.Info("configured + Connect SSRF guard",
		"enabled", connectEnabled,
		"allow_private", connectAllowPrivate,
		"allowed_cidrs", len(allowedCIDRs),
	)

	// High-throughput OTLP Batch Aggregator (decouples span ingest from synchronous SQL writes).
	agg := ingest.NewBatchAggregator(repo, ingest.AggregatorOptions{
		FlushInterval: cfg.OTLP.ParseFlushInterval(),
		MaxPending:    cfg.OTLP.MaxPending,
		OnError: func(err error) {
			logger.Error("otlp batch flush failed", "error", err)
		},
	})
	apiSrv.SetBatchAggregator(agg)

	bgCtx, cancelBg := context.WithCancel(context.Background())
	defer cancelBg()

	if !playgroundMode && cfg.Auth.Enabled && cfg.Auth.LocalAuth.Enabled {
		go apiSrv.StartSessionPruner(bgCtx, logger)
	}

	// Pull scrapers & Retention/TTL cleanup run under HA leader election (pg_try_advisory_lock on Postgres).
	var scrapers []ingest.Scraper
	var scrapeMgr *ingest.ScrapeManager
	if !playgroundMode {
		scrapers = buildScrapers(cfg)
		if len(scrapers) > 0 {
			scrapeMgr = ingest.NewScrapeManager(repo, scrapers...)
			apiSrv.SetScrapeManager(scrapeMgr)
			logger.Info("configured pull scrapers", "count", len(scrapers), "interval", cfg.Scrape.ParseInterval().String())
		}
	}

	retPolicy := cfg.Retention.ParseRetentionPolicy()
	hasRetention := !playgroundMode && (retPolicy.NodeTTL > 0 || retPolicy.SnapshotTTL > 0 || retPolicy.AuditTTL > 0)
	hasDigest := !playgroundMode && cfg.Notifications.Digest.Enabled

	if scrapeMgr != nil || connectEnabled || hasRetention || hasDigest {
		var syncConnectFn func(context.Context)
		if connectEnabled {
			syncConnectFn = apiSrv.SyncAllConnectTargets
		}
		var runDigestFn func(context.Context)
		if hasDigest {
			runDigestFn = func(ctx context.Context) {
				apiSrv.RunScheduledDigestTick(ctx, time.Now().UTC())
			}
			logger.Info("scheduled weekly architecture drift digest enabled",
				"day_of_week", cfg.Notifications.Digest.DayOfWeek,
				"hour_utc", cfg.Notifications.Digest.EffectiveHourUTC(),
				"max_auto_snapshots", cfg.Notifications.Digest.EffectiveMaxAutoSnapshots(),
			)
		}
		go runLeaderLoops(bgCtx, logger, repo, scrapeMgr, syncConnectFn, runDigestFn, cfg.Scrape.ParseInterval(), retPolicy, hasRetention)
	}

	// Optional OTLP/gRPC (h2c) server on :4317
	effectiveGRPCAddr := strings.TrimSpace(*grpcAddr)
	if effectiveGRPCAddr == "" {
		effectiveGRPCAddr = strings.TrimSpace(cfg.OTLP.GRPCAddr)
	}
	if playgroundMode {
		effectiveGRPCAddr = ""
	}
	var grpcSrv *http.Server
	if effectiveGRPCAddr != "" {
		grpcHandler := ingest.NewOTLPGRPCHandler(
			apiSrv.AuthorizeOTLPGRPC,
			func(_ context.Context, wsID string, batch domain.IngestBatch) error {
				agg.Add(wsID, batch)
				return nil
			},
		)
		grpcHandler.SetRateLimiter(apiSrv.AllowOTLPRequest)
		grpcHandler.SetSpansHandler(func(_ context.Context, wsID string, spans []domain.TraceSpan) {
			apiSrv.RecordTelemetrySpans(wsID, spans)
		})
		grpcSrv = ingest.NewOTLPGRPCServer(effectiveGRPCAddr, grpcHandler)
		if !isLoopbackListenAddr(effectiveGRPCAddr) {
			logger.Warn("WARN: OTLP/gRPC (h2c) listener is running plaintext on a non-loopback address; terminate TLS at a proxy or use NewOTLPGRPCServerWithTLS",
				"addr", effectiveGRPCAddr,
			)
		}
		go func() {
			logger.Info("OTLP/gRPC (h2c) listener started", "addr", effectiveGRPCAddr)
			if err := grpcSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				logger.Error("OTLP/gRPC server error", "error", err)
			}
		}()
	}

	// Optional dedicated internal Prometheus /metrics server
	effectiveMetricsAddr := strings.TrimSpace(*metricsAddr)
	if effectiveMetricsAddr == "" {
		effectiveMetricsAddr = strings.TrimSpace(cfg.Security.MetricsAddr)
	}
	if playgroundMode {
		effectiveMetricsAddr = ""
	}
	var metricsSrv *http.Server
	if effectiveMetricsAddr != "" {
		metricsMux := http.NewServeMux()
		metricsMux.Handle("/metrics", apiSrv.MetricsHandler())
		metricsSrv = &http.Server{
			Addr:              effectiveMetricsAddr,
			Handler:           metricsMux,
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			logger.Info("Prometheus /metrics listener started", "addr", effectiveMetricsAddr)
			if err := metricsSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				logger.Error("metrics server error", "error", err)
			}
		}()
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           apiSrv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		logger.Info("All In Eye (AINE) listening", "addr", *addr, "db", redactDSN(*dbPath))
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Error("HTTP server error", "error", err)
			os.Exit(1)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	logger.Info("shutting down All In Eye (AINE)")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cancelBg()
	_ = srv.Shutdown(shutdownCtx)
	if metricsSrv != nil {
		_ = metricsSrv.Shutdown(shutdownCtx)
	}
	if grpcSrv != nil {
		_ = grpcSrv.Shutdown(shutdownCtx)
	}
	if err := agg.Close(shutdownCtx); err != nil {
		logger.Error("failed to flush OTLP aggregator on shutdown", "error", err)
	}
	logger.Info("All In Eye (AINE) stopped")
}

// runLeaderLoops acquires the HA leader lock before running pull scrapers and retention cleanup,
// ensuring only one replica executes background jobs in a multi-replica PostgreSQL deployment.
func runLeaderLoops(
	ctx context.Context,
	logger *slog.Logger,
	repo store.Repository,
	scrapeMgr *ingest.ScrapeManager,
	syncConnect func(context.Context),
	runDigest func(context.Context),
	scrapeInterval time.Duration,
	retPolicy domain.RetentionPolicy,
	hasRetention bool,
) {
	retryTicker := time.NewTicker(15 * time.Second)
	defer retryTicker.Stop()

	for {
		acquired, release, err := repo.TryAcquireLeaderLock(ctx, leaderLockKey)
		if err != nil {
			logger.Warn("leader election check failed, will retry", "error", err)
		} else if acquired {
			logger.Info("acquired HA leader lock for background jobs")
			executeLeaderWork(ctx, logger, repo, scrapeMgr, syncConnect, runDigest, scrapeInterval, retPolicy, hasRetention)
			release()
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-retryTicker.C:
		}
	}
}

func executeLeaderWork(
	ctx context.Context,
	logger *slog.Logger,
	repo store.Repository,
	scrapeMgr *ingest.ScrapeManager,
	syncConnect func(context.Context),
	runDigest func(context.Context),
	scrapeInterval time.Duration,
	retPolicy domain.RetentionPolicy,
	hasRetention bool,
) {
	var scrapeCh <-chan time.Time
	if scrapeMgr != nil || syncConnect != nil {
		if scrapeMgr != nil {
			scrapeMgr.RunAll(ctx)
		}
		if syncConnect != nil {
			syncConnect(ctx)
		}
		t := time.NewTicker(scrapeInterval)
		defer t.Stop()
		scrapeCh = t.C
	}

	var retCh <-chan time.Time
	if hasRetention {
		runRetentionOnce(ctx, logger, repo, retPolicy)
		t := time.NewTicker(retPolicy.CleanupPeriod)
		defer t.Stop()
		retCh = t.C
	}

	var digestCh <-chan time.Time
	if runDigest != nil {
		runDigest(ctx)
		t := time.NewTicker(5 * time.Minute)
		defer t.Stop()
		digestCh = t.C
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-scrapeCh:
			if scrapeMgr != nil {
				scrapeMgr.RunAll(ctx)
			}
			if syncConnect != nil {
				syncConnect(ctx)
			}
		case <-retCh:
			runRetentionOnce(ctx, logger, repo, retPolicy)
		case <-digestCh:
			runDigest(ctx)
		}
	}
}

func runRetentionOnce(ctx context.Context, logger *slog.Logger, repo store.Repository, policy domain.RetentionPolicy) {
	res, err := repo.ApplyRetention(ctx, policy)
	if err != nil {
		logger.Error("retention cleanup failed", "error", err)
		return
	}
	if res.DeletedServices > 0 || res.DeletedEdges > 0 || res.DeletedTopologySnapshots > 0 || res.DeletedAuditEvents > 0 || res.DeletedDigestRuns > 0 {
		logger.Info("retention cleanup completed",
			"deleted_services", res.DeletedServices,
			"deleted_edges", res.DeletedEdges,
			"deleted_snapshots", res.DeletedTopologySnapshots,
			"deleted_audit_events", res.DeletedAuditEvents,
			"deleted_digest_runs", res.DeletedDigestRuns,
		)
	}
}

func initLogger() *slog.Logger {
	level := slog.LevelInfo
	switch strings.ToLower(strings.TrimSpace(firstEnv("", "AINE_LOG_LEVEL", "ATLAS_LOG_LEVEL"))) {
	case "debug":
		level = slog.LevelDebug
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	}
	opts := &slog.HandlerOptions{Level: level}
	var handler slog.Handler
	if strings.EqualFold(strings.TrimSpace(firstEnv("", "AINE_LOG_FORMAT", "ATLAS_LOG_FORMAT")), "json") {
		handler = slog.NewJSONHandler(os.Stdout, opts)
	} else {
		handler = slog.NewTextHandler(os.Stdout, opts)
	}
	logger := slog.New(handler)
	slog.SetDefault(logger)
	return logger
}

// redactDSN masks credentials in postgres://user:pass@host/db before writing to logs.
func redactDSN(dsn string) string {
	if !store.IsPostgresDSN(dsn) {
		return dsn
	}
	schemeIdx := strings.Index(dsn, "://")
	atIdx := strings.LastIndex(dsn, "@")
	if schemeIdx > 0 && atIdx > schemeIdx+3 {
		return dsn[:schemeIdx+3] + "***:***@" + dsn[atIdx+1:]
	}
	return dsn
}

func isLoopbackListenAddr(addr string) bool {
	trimmed := strings.TrimSpace(addr)
	if trimmed == "" {
		return false
	}
	host, _, err := net.SplitHostPort(trimmed)
	if err != nil {
		host = trimmed
	}
	host = strings.TrimSpace(host)
	if host == "" {
		// e.g. ":8080" binds all interfaces.
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	return ip.Unmap().IsLoopback()
}

func buildScrapers(cfg config.AtlasConfig) []ingest.Scraper {
	scraperPolicy := netguard.Policy{
		AllowPrivateNetworks: true,
		AllowLoopback:        true,
	}
	safeDialer := &netguard.SafeDialer{
		Policy: scraperPolicy,
		Dialer: &net.Dialer{Timeout: 5 * time.Second},
	}
	dockerHTTPClient := netguard.NewHTTPClient(scraperPolicy, netguard.HTTPClientOptions{
		Timeout:        8 * time.Second,
		MaxRedirects:   0,
		AllowedSchemes: []string{"http", "https"},
	})

	var out []ingest.Scraper
	for _, k := range cfg.Scrape.Kafka {
		exclude := true
		if k.ExcludeInternal != nil {
			exclude = *k.ExcludeInternal
		}
		out = append(out, &ingest.KafkaScraper{
			TargetName:            k.Name,
			Brokers:               k.Brokers,
			ExcludeInternal:       exclude,
			UseTLS:                k.TLS,
			TLSInsecureSkipVerify: k.TLSInsecureSkipVerify,
			TLSRootCert:           k.TLSRootCert,
			SASLMechanism:         k.SASLMechanism,
			SASLUsername:          k.SASLUsername,
			SASLPassword:          k.SASLPassword,
			DialContext:           safeDialer.DialContext,
		})
	}
	for _, r := range cfg.Scrape.RabbitMQ {
		out = append(out, &ingest.RabbitMQScraper{
			TargetName:    r.Name,
			ManagementURL: r.ManagementURL,
			Username:      r.Username,
			Password:      r.Password,
			VHost:         r.VHost,
		})
	}
	for _, p := range cfg.Scrape.Postgres {
		out = append(out, &ingest.PostgresScraper{
			TargetName:  p.Name,
			Host:        p.Host,
			Port:        p.Port,
			Database:    p.Database,
			User:        p.User,
			Password:    p.Password,
			SSLMode:     p.SSLMode,
			SSLRootCert: p.SSLRootCert,
			Schemas:     p.Schemas,
			DialContext: safeDialer.DialContext,
		})
	}
	for _, d := range cfg.Scrape.Docker {
		host := strings.TrimSpace(d.Host)
		var client *http.Client
		if host != "" && !strings.HasPrefix(host, "unix://") {
			client = dockerHTTPClient
		}
		out = append(out, &ingest.DockerScraper{
			TargetName: d.Name,
			Host:       d.Host,
			Client:     client,
		})
	}
	for _, k := range cfg.Scrape.Kubernetes {
		out = append(out, &ingest.KubernetesScraper{
			TargetName:   k.Name,
			APIServer:    k.APIServer,
			Token:        k.Token,
			TokenFile:    k.TokenFile,
			CAFile:       k.CAFile,
			InsecureSkip: k.InsecureSkip,
			Namespaces:   k.Namespaces,
		})
	}
	out = appendCloudScrapers(out, cfg)
	return out
}

func firstEnv(fallback string, keys ...string) string {
	for _, k := range keys {
		if v := os.Getenv(k); v != "" {
			return v
		}
	}
	return fallback
}

func runDemoOTLPGenerator(logger *slog.Logger, targetURL string, interval time.Duration) {
	if interval < time.Second {
		interval = time.Second
	}
	client := &http.Client{Timeout: 5 * time.Second}
	logger.Info("demo-otlp generator started", "target", targetURL, "interval", interval.String())

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	send := func(tick int) {
		payload := ingest.BuildDemoOTLPPayload(tick)
		resp, err := client.Post(targetURL, "application/json", bytes.NewReader(payload))
		if err != nil {
			logger.Warn("demo-otlp post failed", "error", err)
			return
		}
		_ = resp.Body.Close()
		if resp.StatusCode >= 300 {
			logger.Warn("demo-otlp unexpected status", "status", resp.StatusCode)
		}
	}

	tick := 1
	send(tick)
	for {
		select {
		case <-stop:
			logger.Info("demo-otlp generator stopped")
			return
		case <-ticker.C:
			tick++
			send(tick)
		}
	}
}
