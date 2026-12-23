//go:build !enterprise

package main

import (
	"log/slog"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/api"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/config"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
)

func configureEnterprise(_ *api.Server, cfg config.AtlasConfig, logger *slog.Logger) {
	if cfg.Enterprise.LicenseFile != "" {
		logger.Warn("enterprise.licenseFile configured, but this binary was built in OSS mode")
	}
	if len(cfg.Scrape.Cloud) > 0 {
		logger.Warn("scrape.cloud targets configured, but cloud scrapers require AINE Enterprise edition", "count", len(cfg.Scrape.Cloud))
	}
}

func appendCloudScrapers(out []ingest.Scraper, _ config.AtlasConfig) []ingest.Scraper {
	return out
}
