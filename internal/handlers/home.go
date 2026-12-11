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

	if err := homeTemplate.Execute(w, nil); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
