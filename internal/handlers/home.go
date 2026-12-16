package handlers

import (
	"net/http"

	"github.com/joakes90/homepage/internal/web"
)

var homeTemplate = web.ParseTemplates("web/templates/home.html")

func Home(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}

	// The panel picks its provider from this: 'remote' when a key is present,
	// 'mock' otherwise, so the page keeps working on a checkout with no key.
	if err := homeTemplate.Execute(w, map[string]any{
		"AgentRemote": AgentEnabled(),
	}); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
