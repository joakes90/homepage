package handlers

import (
	"net/http"

	"github.com/joakes90/homepage/internal/web"
)

var primaStradaTemplate = web.ParseTemplates("web/templates/primastrada.html")

func PrimaStrada(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/primastrada" {
		http.NotFound(w, r)
		return
	}

	if err := primaStradaTemplate.Execute(w, nil); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
