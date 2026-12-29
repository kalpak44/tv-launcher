package main

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// mediaProxy relays a home-media-tv server under /media/, so the page reaches it over
// the launcher's own origin and the token never leaves the server.
// The target is read per request, so a change on the manage page applies at once.
func mediaProxy(st *store) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m := st.get().Media
		target, err := url.Parse(strings.TrimRight(m.URL, "/"))
		if m.URL == "" || err != nil || target.Host == "" {
			http.Error(w, "no media server configured", http.StatusServiceUnavailable)
			return
		}
		rp := &httputil.ReverseProxy{
			Rewrite: func(pr *httputil.ProxyRequest) {
				pr.SetURL(target)
				pr.Out.URL.Path = target.Path + strings.TrimPrefix(pr.In.URL.Path, "/media")
				pr.Out.URL.RawPath = ""
				pr.Out.Header.Del("Cookie")
				if m.Token != "" {
					pr.Out.Header.Set("Authorization", "Bearer "+m.Token)
				}
			},
		}
		rp.ServeHTTP(w, r)
	})
}
