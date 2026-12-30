package main

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func newServer(cfg config, st *store, h *hub, tv *iptv, px *proxy) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	})

	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, r *http.Request) {
		out := publicState(st.get())
		out["publicURL"] = cfg.publicURL
		writeJSONResp(w, r, out)
	})

	// PUT takes any subset of apps, settings and the non-secret IPTV fields.
	mux.HandleFunc("PUT /api/config", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Apps     *[]App    `json:"apps"`
			Settings *Settings `json:"settings"`
			IPTV     *struct {
				EPG          *string   `json:"epg"`
				HiddenGroups *[]string `json:"hiddenGroups"`
				Favorites    *[]string `json:"favorites"`
				Recent       *[]string `json:"recent"`
				Last         *string   `json:"last"`
			} `json:"iptv"`
			// Token is write-only: absent keeps it, "" clears it.
			Media *struct {
				URL   *string `json:"url"`
				Token *string `json:"token"`
			} `json:"media"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if in.Apps != nil {
			for _, a := range *in.Apps {
				if !builtin(a.Kind) && !validURL(a.URL) {
					http.Error(w, fmt.Sprintf("%q needs an http(s) address", a.Name), http.StatusBadRequest)
					return
				}
			}
		}
		if in.Media != nil && in.Media.URL != nil && *in.Media.URL != "" && !validURL(*in.Media.URL) {
			http.Error(w, "the media server needs an http(s) address", http.StatusBadRequest)
			return
		}
		epgChanged := false
		st2, err := st.update(func(s *State) {
			if in.Apps != nil {
				s.Apps = *in.Apps
			}
			if in.Settings != nil {
				s.Settings = *in.Settings
				if s.Settings.ScreensaverMin < 0 {
					s.Settings.ScreensaverMin = 0
				}
			}
			if m := in.Media; m != nil {
				if m.URL != nil {
					s.Media.URL = strings.TrimSpace(*m.URL)
				}
				if m.Token != nil {
					s.Media.Token = strings.TrimSpace(*m.Token)
				}
			}
			if v := in.IPTV; v != nil {
				if v.EPG != nil && strings.TrimSpace(*v.EPG) != s.IPTV.EPG {
					s.IPTV.EPG = strings.TrimSpace(*v.EPG)
					epgChanged = true
				}
				if v.HiddenGroups != nil {
					s.IPTV.HiddenGroups = *v.HiddenGroups
				}
				if v.Favorites != nil {
					s.IPTV.Favorites = *v.Favorites
				}
				if v.Recent != nil {
					s.IPTV.Recent = limit(*v.Recent, 30)
				}
				if v.Last != nil {
					s.IPTV.Last = *v.Last
				}
			}
		})
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if epgChanged {
			tv.requestReload()
		}
		writeJSONResp(w, r, publicState(st2))
	})

	// The playlist is write-only: a URL, or the M3U text itself.
	mux.HandleFunc("POST /api/iptv/playlist", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Value string `json:"value"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&in); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		v := strings.TrimSpace(in.Value)
		src := ""
		switch {
		case v == "":
			_ = os.Remove(st.playlistFile())
		case strings.HasPrefix(v, "#EXTM3U"):
			if err := os.WriteFile(st.playlistFile(), []byte(v), 0o600); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			src = "file"
		case validURL(v):
			src = v
		default:
			http.Error(w, "paste an http(s) playlist address or the playlist text starting with #EXTM3U", http.StatusBadRequest)
			return
		}
		st2, err := st.update(func(s *State) { s.IPTV.Playlist = src })
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		tv.requestReload()
		writeJSONResp(w, r, publicState(st2))
	})

	mux.HandleFunc("POST /api/iptv/reload", func(w http.ResponseWriter, _ *http.Request) {
		tv.requestReload()
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("GET /api/iptv/channels", func(w http.ResponseWriter, r *http.Request) {
		writeJSONResp(w, r, tv.channels())
	})

	mux.HandleFunc("GET /api/iptv/now", func(w http.ResponseWriter, r *http.Request) {
		ids := strings.Split(r.URL.Query().Get("ids"), ",")
		writeJSONResp(w, r, tv.now(limit(ids, 200)))
	})

	// from/to pick a span for browsing the archive; without them, the next 12 hours.
	mux.HandleFunc("GET /api/iptv/guide", func(w http.ResponseWriter, r *http.Request) {
		now := time.Now().Unix()
		from, to := now-3600, now+12*3600
		if f, err := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64); err == nil {
			from = f
			to = from + 26*3600
		}
		if t, err := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64); err == nil && t > from && t-from <= 2*86400 {
			to = t
		}
		ps := tv.programmes(r.URL.Query().Get("id"), from, to)
		if ps == nil {
			ps = []Prog{}
		}
		writeJSONResp(w, r, ps)
	})

	mux.HandleFunc("GET /iptv/live/{id}", func(w http.ResponseWriter, r *http.Request) {
		c, ok := tv.channel(strings.TrimSuffix(r.PathValue("id"), ".m3u8"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		// The channel URL comes from the stored playlist, never from the client.
		px.forwardTrack(w, r, c.URL, audioParam(r))
	})
	// An archived span of a channel; the address is built from the stored playlist.
	mux.HandleFunc("GET /iptv/archive/{id}", func(w http.ResponseWriter, r *http.Request) {
		c, ok := tv.channel(strings.TrimSuffix(r.PathValue("id"), ".m3u8"))
		start, err1 := strconv.ParseInt(r.URL.Query().Get("start"), 10, 64)
		end, err2 := strconv.ParseInt(r.URL.Query().Get("end"), 10, 64)
		now := time.Now().Unix()
		if !ok || err1 != nil || err2 != nil || end <= start || end-start > 8*3600 ||
			start < now-int64(c.CatchupDays)*86400 || start > now {
			http.Error(w, "no such recording", http.StatusNotFound)
			return
		}
		u, ok := archiveURL(c, start, min(end, now)-start)
		if !ok {
			http.Error(w, "this channel has no archive", http.StatusNotFound)
			return
		}
		px.forwardTrack(w, r, u, audioParam(r))
	})
	mux.HandleFunc("GET /iptv/p", px.relay)

	// The whole API, writes included: rotate, rename and trash, as the Android client does.
	media := mediaProxy(st)
	for _, m := range []string{"GET", "POST", "DELETE"} {
		mux.Handle(m+" /media/api/", media)
	}

	mux.HandleFunc("POST /api/paste", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Text string `json:"text"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in); err != nil || strings.TrimSpace(in.Text) == "" {
			http.Error(w, "nothing to send", http.StatusBadRequest)
			return
		}
		writeJSONResp(w, r, st.addPaste(strings.TrimSpace(in.Text)))
	})
	mux.HandleFunc("GET /api/pastes", func(w http.ResponseWriter, r *http.Request) {
		writeJSONResp(w, r, st.getPastes())
	})

	dg := &diag{}
	mux.HandleFunc("POST /api/diag", dg.add)
	mux.HandleFunc("GET /api/diag", dg.list)

	mux.HandleFunc("GET /api/events", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		c := h.subscribe()
		defer h.unsubscribe(c)
		b, _ := json.Marshal(tv.getStatus())
		fmt.Fprintf(w, "retry: 3000\nevent: iptv\ndata: %s\n\n", b)
		fl.Flush()
		// Proxies close idle streams; a comment every 25 s keeps this one open.
		ping := time.NewTicker(25 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case msg := <-c:
				_, _ = w.Write(msg)
				fl.Flush()
			case <-ping.C:
				_, _ = w.Write([]byte(": ping\n\n"))
				fl.Flush()
			}
		}
	})

	mux.HandleFunc("GET /msx/start.json", msxStart())
	mux.HandleFunc("GET /start.json", msxStart())

	mux.Handle("GET /", staticHandler(cfg.webDir))
	return mux
}

// staticHandler serves the TV app at / and the manage page at /manage.
func staticHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manage", "/manage/", "/phone":
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, filepath.Join(dir, "manage.html"))
			return
		}
		if strings.HasPrefix(r.URL.Path, "/wallpapers/") {
			w.Header().Set("Cache-Control", "public, max-age=604800")
		} else {
			// Unhashed bundles: revalidate so a new image reaches the TV on its next load.
			w.Header().Set("Cache-Control", "no-cache")
		}
		fs.ServeHTTP(w, r)
	})
}

func writeJSONResp(w http.ResponseWriter, r *http.Request, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	// The channel list is a few hundred kilobytes; the TV is on Wi-Fi.
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		gz := gzip.NewWriter(w)
		defer gz.Close()
		_ = json.NewEncoder(gz).Encode(v)
		return
	}
	_ = json.NewEncoder(w).Encode(v)
}

// audioParam is the ?audio= track number, 1 to 8; anything else means the default mix.
func audioParam(r *http.Request) int {
	n, err := strconv.Atoi(r.URL.Query().Get("audio"))
	if err != nil || n < 1 || n > 8 {
		return 0
	}
	return n
}

func validURL(s string) bool {
	u, err := url.Parse(strings.TrimSpace(s))
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func limit(v []string, n int) []string {
	if len(v) > n {
		return v[:n]
	}
	return v
}
