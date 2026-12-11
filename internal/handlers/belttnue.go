package handlers

import (
	"net/http"

	"github.com/joakes90/homepage/internal/web"
)

var beltTuneTemplate = web.ParseTemplates("web/templates/belttune.html")

func BeltTune(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/belttune" {
		http.NotFound(w, r)
		return
	}

	if err := beltTuneTemplate.Execute(w, nil); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
