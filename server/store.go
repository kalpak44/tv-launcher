package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// App is one tile in the dock. Kinds "iptv" and "media" open built-in screens instead of a URL.
type App struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	URL   string `json:"url"`
	Icon  string `json:"icon"`
	Color string `json:"color"`
	Kind  string `json:"kind"`
}

type Settings struct {
	ScreensaverMin int      `json:"screensaverMin"`
	Clock24        bool     `json:"clock24"`
	ShowAdult      bool     `json:"showAdult"`
	Wallpapers     []string `json:"wallpapers"`
}

// IPTVConfig holds the playlist source. Playlist is never sent to a client: it
// usually carries the subscriber's token.
type IPTVConfig struct {
	Playlist     string   `json:"playlist"`
	EPG          string   `json:"epg"`
	HiddenGroups []string `json:"hiddenGroups"`
	Favorites    []string `json:"favorites"`
	Recent       []string `json:"recent"`
	Last         string   `json:"last"`
}

// MediaConfig points at a home-media-tv server. Token, like the playlist, is never sent back.
type MediaConfig struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

type State struct {
	Apps     []App       `json:"apps"`
	Settings Settings    `json:"settings"`
	IPTV     IPTVConfig  `json:"iptv"`
	Media    MediaConfig `json:"media"`
}

type Paste struct {
	ID   int64  `json:"id"`
	Text string `json:"text"`
	At   int64  `json:"at"`
}

type store struct {
	mu      sync.Mutex
	dir     string
	state   State
	pastes  []Paste
	hub     *hub
	version int64
}

func defaultState(seed, mediaURL string) State {
	s := State{Settings: Settings{ScreensaverMin: 5, Clock24: true}, Media: MediaConfig{URL: mediaURL}}
	// SEED_APPS is "Name|URL|Icon;Name|URL|Icon", read only when no config exists yet.
	for _, item := range strings.Split(seed, ";") {
		f := strings.Split(strings.TrimSpace(item), "|")
		if len(f) < 2 || f[0] == "" || f[1] == "" {
			continue
		}
		a := App{Name: f[0], URL: f[1], Kind: "web"}
		if len(f) > 2 {
			a.Icon = f[2]
		}
		s.Apps = append(s.Apps, a)
	}
	s.Apps = append(s.Apps, App{Name: "Media", Kind: "media"})
	s.Apps = append(s.Apps, App{Name: "IPTV", Kind: "iptv"})
	normalizeApps(s.Apps)
	return s
}

var palette = []string{"#e5484d", "#3e63dd", "#30a46c", "#f76b15", "#8e4ec6", "#12a594", "#d6409f", "#ffb224"}

func normalizeApps(apps []App) {
	for i := range apps {
		a := &apps[i]
		a.Name = strings.TrimSpace(a.Name)
		a.URL = strings.TrimSpace(a.URL)
		if !builtin(a.Kind) {
			a.Kind = "web"
		}
		if a.ID == "" {
			a.ID = fmt.Sprintf("a%x%d", time.Now().UnixNano(), i)
		}
		if a.Color == "" {
			a.Color = palette[i%len(palette)]
		}
	}
}

func builtin(kind string) bool { return kind == "iptv" || kind == "media" }

func openStore(dir, seed, mediaURL string, h *hub) (*store, error) {
	s := &store{dir: dir, hub: h}
	b, err := os.ReadFile(filepath.Join(dir, "config.json"))
	switch {
	case os.IsNotExist(err):
		s.state = defaultState(seed, mediaURL)
		if err := s.saveLocked(); err != nil {
			return nil, err
		}
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(b, &s.state); err != nil {
			return nil, fmt.Errorf("config.json: %w", err)
		}
	}
	if b, err := os.ReadFile(filepath.Join(dir, "pastes.json")); err == nil {
		_ = json.Unmarshal(b, &s.pastes)
	}
	return s, nil
}

// saveLocked writes through a temp file so a crash never leaves half a config.
func (s *store) saveLocked() error {
	return writeJSON(filepath.Join(s.dir, "config.json"), s.state)
}

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (s *store) get() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}

// update applies fn and persists, then tells every TV.
func (s *store) update(fn func(*State)) (State, error) {
	s.mu.Lock()
	fn(&s.state)
	normalizeApps(s.state.Apps)
	err := s.saveLocked()
	st := s.state
	s.mu.Unlock()
	if err == nil {
		s.hub.send("config", publicState(st))
	}
	return st, err
}

func (s *store) addPaste(text string) Paste {
	s.mu.Lock()
	p := Paste{ID: time.Now().UnixMilli(), Text: text, At: time.Now().Unix()}
	s.pastes = append([]Paste{p}, s.pastes...)
	if len(s.pastes) > 20 {
		s.pastes = s.pastes[:20]
	}
	_ = writeJSON(filepath.Join(s.dir, "pastes.json"), s.pastes)
	s.mu.Unlock()
	s.hub.send("paste", p)
	return p
}

func (s *store) getPastes() []Paste {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Paste(nil), s.pastes...)
}

func (s *store) playlistFile() string { return filepath.Join(s.dir, "playlist.m3u") }

// publicState is what any client may read: the playlist becomes a hint.
func publicState(st State) map[string]any {
	iptv := map[string]any{
		"playlistSet":  st.IPTV.Playlist != "",
		"playlistHint": hint(st.IPTV.Playlist),
		"epg":          st.IPTV.EPG,
		"hiddenGroups": nonNil(st.IPTV.HiddenGroups),
		"favorites":    nonNil(st.IPTV.Favorites),
		"recent":       nonNil(st.IPTV.Recent),
		"last":         st.IPTV.Last,
	}
	st.Settings.Wallpapers = nonNil(st.Settings.Wallpapers)
	apps := st.Apps
	if apps == nil {
		apps = []App{}
	}
	media := map[string]any{"url": st.Media.URL, "tokenSet": st.Media.Token != ""}
	return map[string]any{"apps": apps, "settings": st.Settings, "iptv": iptv, "media": media}
}

func hint(p string) string {
	switch {
	case p == "":
		return ""
	case p == "file":
		return "pasted playlist"
	}
	host := p
	if i := strings.Index(host, "://"); i >= 0 {
		host = host[i+3:]
	}
	if i := strings.IndexByte(host, '/'); i >= 0 {
		host = host[:i]
	}
	return host + " …" + p[max(0, len(p)-4):]
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}
