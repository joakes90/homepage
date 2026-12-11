// Package web holds small helpers shared by the site's HTTP handlers.
package web

import (
	"html/template"
	"os"
	"path/filepath"
	"strconv"
)

// staticRoot is the on-disk directory mounted at /static/. Like the file
// server in cmd/server, this is relative to the working directory the server
// is started from (the repo root).
const staticRoot = "web/static"

// AssetURL returns the URL for a file under web/static/, suffixed with a
// cache-busting query derived from the file's modification time.
//
// Browsers cache CSS and JS aggressively and this site has no build step to
// hash filenames, so an unchanged URL can keep serving a stale stylesheet long
// after a deploy — which once left the hero chat panel completely unstyled.
// Keying the query on mtime means editing a file changes its URL on the very
// next request, with nothing to remember to bump.
//
// The stat runs per render: it is one syscall per asset per page view, and
// caching it would reintroduce exactly the staleness this prevents.
func AssetURL(rel string) string {
	url := "/static/" + rel

	if fi, err := os.Stat(filepath.Join(staticRoot, rel)); err == nil {
		return url + "?v=" + strconv.FormatInt(fi.ModTime().Unix(), 10)
	}

	// Missing file: serve the plain URL and let the file server 404 it,
	// rather than inventing a version that can never resolve.
	return url
}

// ParseTemplates parses template files with the "asset" helper available, so
// templates can write {{asset "css/style.css"}} instead of hard-coding a URL
// that browsers may keep cached.
func ParseTemplates(files ...string) *template.Template {
	return template.Must(template.New(filepath.Base(files[0])).
		Funcs(template.FuncMap{"asset": AssetURL}).
		ParseFiles(files...))
}
