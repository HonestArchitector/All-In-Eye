package api

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var embeddedWeb embed.FS

func webFS() (fs.FS, error) {
	return fs.Sub(embeddedWeb, "dist")
}
