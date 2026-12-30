package main

import (
	"net/http"
	"strings"
)

// msxStart answers Media Station X, which asks <address>/msx/start.json what to open.
// It is the same shape Lampa serves: the action opens the launcher, and the parameter
// points back at this file. The base is the address the TV asked for, not PUBLIC_URL, so
// a TV that rejects the certificate stays on the plain-HTTP port.
func msxStart() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		scheme := "http"
		if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
			scheme = "https"
		}
		base := scheme + "://" + r.Host
		w.Header().Set("Access-Control-Allow-Origin", "*")
		writeJSONResp(w, r, map[string]string{
			"name":      "TV Launcher",
			"version":   "1.0.0",
			"parameter": "content:" + base + "/msx/start.json",
			"action":    "link:" + base + "/",
		})
	}
}
