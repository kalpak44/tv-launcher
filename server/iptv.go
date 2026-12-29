package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	playlistEvery = 6 * time.Hour
	guideEvery    = 12 * time.Hour
	guidePast     = 6 * time.Hour
	guideAhead    = 48 * time.Hour
	// maxArchiveDays caps how much of the guide's past is kept for browsing the archive.
	maxArchiveDays = 7
)

type catalog struct {
	chans   []Channel
	byID    map[string]int
	groups  []string
	matches map[string]guideMatch
	icons   map[string]string
	progs   map[string][]Prog
}

type iptvStatus struct {
	Loading    bool   `json:"loading"`
	Error      string `json:"error,omitempty"`
	Channels   int    `json:"channels"`
	LoadedAt   int64  `json:"loadedAt,omitempty"`
	GuideBusy  bool   `json:"guideLoading"`
	GuideError string `json:"guideError,omitempty"`
	Guided     int    `json:"guided"`
	GuideAt    int64  `json:"guideAt,omitempty"`
}

type iptv struct {
	st     *store
	hub    *hub
	client *http.Client
	ua     string
	reload chan struct{}

	mu     sync.RWMutex
	cat    catalog
	status iptvStatus
}

func newIPTV(st *store, h *hub, ua string) *iptv {
	return &iptv{
		st:     st,
		hub:    h,
		ua:     ua,
		client: &http.Client{Timeout: 10 * time.Minute},
		reload: make(chan struct{}, 1),
	}
}

// requestReload is called after the phone changes the playlist or the guide.
func (t *iptv) requestReload() {
	select {
	case t.reload <- struct{}{}:
	default:
	}
}

func (t *iptv) loop(ctx context.Context) {
	var lastGuide time.Time
	for {
		src := t.st.get().IPTV
		if t.loadPlaylist(ctx, src.Playlist) && src.EPG != "" &&
			(time.Since(lastGuide) > guideEvery || t.guideStale()) {
			t.loadGuide(ctx, src.EPG)
			lastGuide = time.Now()
		}
		timer := time.NewTimer(playlistEvery)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-t.reload:
			lastGuide = time.Time{}
		case <-timer.C:
		}
		timer.Stop()
	}
}

func (t *iptv) guideStale() bool {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.cat.progs == nil
}

func (t *iptv) setStatus(fn func(*iptvStatus)) {
	t.mu.Lock()
	fn(&t.status)
	s := t.status
	t.mu.Unlock()
	t.hub.send("iptv", s)
}

func (t *iptv) open(ctx context.Context, src string) (io.ReadCloser, error) {
	if src == "file" {
		return os.Open(t.st.playlistFile())
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", t.ua)
	resp, err := t.client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("%s answered %s", req.URL.Host, resp.Status)
	}
	return resp.Body, nil
}

func (t *iptv) loadPlaylist(ctx context.Context, src string) bool {
	if src == "" {
		t.mu.Lock()
		t.cat = catalog{}
		t.mu.Unlock()
		t.setStatus(func(s *iptvStatus) { *s = iptvStatus{} })
		return false
	}
	t.setStatus(func(s *iptvStatus) { s.Loading, s.Error = true, "" })
	body, err := t.open(ctx, src)
	if err != nil {
		log.Printf("playlist: %v", err)
		t.setStatus(func(s *iptvStatus) { s.Loading, s.Error = false, err.Error() })
		return false
	}
	chans, groups := parseM3U(body)
	body.Close()
	if len(chans) == 0 {
		t.setStatus(func(s *iptvStatus) { s.Loading, s.Error = false, "the playlist has no channels" })
		return false
	}
	byID := make(map[string]int, len(chans))
	for i, c := range chans {
		byID[c.ID] = i
	}
	t.mu.Lock()
	old := t.cat
	t.cat = catalog{chans: chans, byID: byID, groups: groups, icons: old.icons, progs: old.progs}
	if old.progs != nil {
		t.cat.matches = matchChannelsFromGuide(chans, old)
	}
	t.mu.Unlock()
	log.Printf("playlist: %d channels in %d groups", len(chans), len(groups))
	t.setStatus(func(s *iptvStatus) {
		s.Loading, s.Channels, s.LoadedAt = false, len(chans), time.Now().Unix()
	})
	return true
}

// matchChannelsFromGuide keeps guide matches for channels that survived a playlist refresh.
func matchChannelsFromGuide(chans []Channel, old catalog) map[string]guideMatch {
	out := map[string]guideMatch{}
	for _, c := range chans {
		if m, ok := old.matches[c.ID]; ok {
			out[c.ID] = m
		}
	}
	return out
}

func (t *iptv) loadGuide(ctx context.Context, src string) {
	t.setStatus(func(s *iptvStatus) { s.GuideBusy, s.GuideError = true, "" })
	started := time.Now()
	body, err := t.open(ctx, src)
	if err == nil {
		t.mu.RLock()
		chans := t.cat.chans
		t.mu.RUnlock()
		var (
			matches map[string]guideMatch
			icons   map[string]string
			progs   map[string][]Prog
		)
		now := time.Now()
		past := guidePast
		for _, c := range chans {
			if d := time.Duration(min(c.CatchupDays, maxArchiveDays)) * 24 * time.Hour; d > past {
				past = d
			}
		}
		matches, icons, progs, err = parseEPG(body, chans, now.Add(-past), now.Add(guideAhead), now.Add(-guidePast))
		body.Close()
		// Parsing a large guide leaves a peak the process would otherwise keep reserved.
		defer debug.FreeOSMemory()
		if err == nil {
			for _, p := range progs {
				sort.Slice(p, func(i, j int) bool { return p[i].Start < p[j].Start })
			}
			t.mu.Lock()
			t.cat.matches, t.cat.icons, t.cat.progs = matches, icons, progs
			t.mu.Unlock()
			log.Printf("guide: %d of %d channels matched in %s", len(matches), len(chans), time.Since(started).Round(time.Second))
			t.setStatus(func(s *iptvStatus) {
				s.GuideBusy, s.Guided, s.GuideAt = false, len(matches), time.Now().Unix()
			})
			return
		}
	}
	log.Printf("guide: %v", err)
	t.setStatus(func(s *iptvStatus) { s.GuideBusy, s.GuideError = false, err.Error() })
}

func (t *iptv) getStatus() iptvStatus {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.status
}

func (t *iptv) channel(id string) (Channel, bool) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	i, ok := t.cat.byID[id]
	if !ok {
		return Channel{}, false
	}
	return t.cat.chans[i], true
}

type channelsView struct {
	Status   iptvStatus `json:"status"`
	Groups   []string   `json:"groups"`
	Channels [][]any    `json:"channels"`
}

// channels returns the list compactly: [id, number, name, group index, logo, has guide,
// archive days].
func (t *iptv) channels() channelsView {
	t.mu.RLock()
	defer t.mu.RUnlock()
	gi := make(map[string]int, len(t.cat.groups))
	for i, g := range t.cat.groups {
		gi[g] = i
	}
	out := make([][]any, 0, len(t.cat.chans))
	for _, c := range t.cat.chans {
		m, guided := t.cat.matches[c.ID]
		logo := c.Logo
		if logo == "" && guided {
			logo = t.cat.icons[m.epgID]
		}
		g := 0
		if guided && len(t.cat.progs[m.epgID]) > 0 {
			g = 1
		}
		days := 0
		if _, ok := archiveURL(c, 0, 1); ok {
			days = c.CatchupDays
		}
		out = append(out, []any{c.ID, c.Num, c.Name, gi[c.Group], logo, g, days})
	}
	groups := t.cat.groups
	if groups == nil {
		groups = []string{}
	}
	return channelsView{Status: t.status, Groups: groups, Channels: out}
}

// programmes returns a channel's guide between from and to, shifted for timeshift copies.
func (t *iptv) programmes(id string, from, to int64) []Prog {
	t.mu.RLock()
	defer t.mu.RUnlock()
	m, ok := t.cat.matches[id]
	if !ok {
		return nil
	}
	shift := int64(m.shift) * 3600
	var out []Prog
	for _, p := range t.cat.progs[m.epgID] {
		p.Start += shift
		p.Stop += shift
		if p.Stop > from && p.Start < to {
			out = append(out, p)
		}
	}
	return out
}

// now returns the current and next programme for each id, without descriptions.
func (t *iptv) now(ids []string) map[string][]Prog {
	ts := time.Now().Unix()
	out := make(map[string][]Prog, len(ids))
	for _, id := range ids {
		ps := t.programmes(strings.TrimSpace(id), ts, ts+12*3600)
		if len(ps) > 2 {
			ps = ps[:2]
		}
		for i := range ps {
			ps[i].Desc = ""
		}
		if len(ps) > 0 {
			out[id] = ps
		}
	}
	return out
}
