package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

const samplePlaylist = `#EXTM3U
#EXTINF:0 tvg-name="Первый канал" catchup="flussonic" catchup-days="5" group-title="Россия", Первый канал
http://example.test/243/video.m3u8?token=T
#EXTINF:0 tvg-name="Первый канал +2" group-title="Россия", Первый канал +2
http://example.test/701/video.m3u8?token=T
#EXTINF:-1 group-title="Новости", РБК-ТВ
http://example.test/9/video.m3u8
#EXTINF:-1 group-title="Россия", Без гида, с запятой
http://example.test/10/video.m3u8
`

const sampleGuide = `<?xml version="1.0" encoding="utf-8" ?>
<tv>
<channel id="pervy"><display-name >Первый канал [RU]</display-name><icon src="https://logo.test/pervy.png"/></channel>
<channel id="rbk"><display-name>РБК</display-name></channel>
<programme start="20261229100000 +0000" stop="20261229110000 +0000" channel="pervy"><title>Новости</title><desc>Выпуск</desc></programme>
<programme start="20261229110000 +0000" stop="20261229120000 +0000" channel="pervy"><title>Время</title></programme>
<programme start="20261201100000 +0000" stop="20261201110000 +0000" channel="pervy"><title>Old</title></programme>
<programme start="20261229100000 +0000" stop="20261229120000 +0000" channel="rbk"><title>Рынки</title></programme>
<programme start="20261229100000 +0000" stop="20261229120000 +0000" channel="other"><title>Skip</title></programme>
</tv>`

func TestParseM3UKeepsGroupOrderAndStableIDs(t *testing.T) {
	chans, groups := parseM3U(strings.NewReader(samplePlaylist))
	if len(chans) != 4 {
		t.Fatalf("got %d channels", len(chans))
	}
	if strings.Join(groups, ",") != "Россия,Новости" {
		t.Fatalf("groups %v", groups)
	}
	if chans[3].Name != "Без гида, с запятой" {
		t.Fatalf("name with comma: %q", chans[3].Name)
	}
	again, _ := parseM3U(strings.NewReader(samplePlaylist))
	if again[0].ID != chans[0].ID || chans[0].ID == chans[1].ID {
		t.Fatal("channel IDs must be stable and distinct")
	}
}

func TestParseEPGMatchesNamesShiftsAndWindow(t *testing.T) {
	chans, _ := parseM3U(strings.NewReader(samplePlaylist))
	from := time.Date(2026, 12, 29, 9, 0, 0, 0, time.UTC)
	matches, icons, progs, err := parseEPG(strings.NewReader(sampleGuide), chans, from, from.Add(24*time.Hour), from)
	if err != nil {
		t.Fatal(err)
	}
	if m := matches[chans[0].ID]; m.epgID != "pervy" || m.shift != 0 {
		t.Fatalf("base channel: %+v", m)
	}
	if m := matches[chans[1].ID]; m.epgID != "pervy" || m.shift != 2 {
		t.Fatalf("+2 channel: %+v", m)
	}
	if matches[chans[2].ID].epgID != "rbk" {
		t.Fatal("РБК-ТВ should find РБК")
	}
	if _, ok := matches[chans[3].ID]; ok {
		t.Fatal("unknown channel must not match")
	}
	if len(progs["pervy"]) != 2 || progs["other"] != nil {
		t.Fatalf("window/filter: %+v", progs)
	}
	if icons["pervy"] == "" {
		t.Fatal("icon missing")
	}

	tv := &iptv{}
	tv.cat = catalog{chans: chans, matches: matches, progs: progs}
	at := time.Date(2026, 12, 29, 12, 30, 0, 0, time.UTC).Unix()
	ps := tv.programmes(chans[1].ID, at, at+1)
	if len(ps) != 1 || ps[0].Title != "Новости" {
		t.Fatalf("shifted channel at 12:30 should air the 10:00 show: %+v", ps)
	}
}

func TestProxyRewritesAndSigns(t *testing.T) {
	p := newProxy([]byte("0123456789abcdef0123456789abcdef"), "ua")
	base, _ := url.Parse("http://cdn.test:8222/243/video.m3u8?token=T")
	in := "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXT-X-STREAM-INF:BANDWIDTH=1\ntracks-v1a1/mono.m3u8?token=T\n"
	out := string(p.rewrite([]byte(in), base))
	want := p.link("http://cdn.test:8222/243/tracks-v1a1/mono.m3u8?token=T")
	if !strings.Contains(out, want+"\n") {
		t.Fatalf("variant not rewritten:\n%s", out)
	}
	if !strings.Contains(out, `URI="`+p.link("http://cdn.test:8222/243/key.bin")+`"`) {
		t.Fatalf("key URI not rewritten:\n%s", out)
	}
	if p.sign("http://a") == p.sign("http://b") {
		t.Fatal("signatures must differ per URL")
	}
}

func TestPublicStateHidesPlaylist(t *testing.T) {
	st := State{IPTV: IPTVConfig{Playlist: "https://iptv.test/play/SECRET123/list.m3u"}}
	out := publicState(st)
	iptv := out["iptv"].(map[string]any)
	if strings.Contains(iptv["playlistHint"].(string), "SECRET") {
		t.Fatalf("hint leaks the token: %v", iptv["playlistHint"])
	}
	if _, ok := out["media"].(map[string]any)["token"]; ok {
		t.Fatal("media token must not be public")
	}
	if iptv["playlistSet"] != true {
		t.Fatal("playlistSet")
	}
}

func TestSeedApps(t *testing.T) {
	s := defaultState("Lampa|https://lampa.test|https://lampa.test/i.svg; bad ;Tube|https://tube.test", "http://media.test")
	if len(s.Apps) != 4 || s.Apps[0].Icon == "" || s.Apps[2].Kind != "media" || s.Apps[3].Kind != "iptv" {
		t.Fatalf("%+v", s.Apps)
	}
}

// Building the router panics on conflicting patterns, so this catches them before a deploy.
func TestRouterServesPagesAndProxiesMedia(t *testing.T) {
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/list" || r.Header.Get("Authorization") != "Bearer tok" {
			http.Error(w, "bad", http.StatusTeapot)
			return
		}
		w.Write([]byte(`{"total":0}`))
	}))
	defer media.Close()

	dir := t.TempDir()
	h := newHub()
	st, err := openStore(dir, "", media.URL, h)
	if err != nil {
		t.Fatal(err)
	}
	st.update(func(s *State) { s.Media.Token = "tok" })
	srv := httptest.NewServer(newServer(config{webDir: dir}, st, h, newIPTV(st, h, "ua"), newProxy(make([]byte, 32), "ua")))
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/media/api/list?path=/")
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("media proxy: %v %v", err, resp.StatusCode)
	}
	resp, _ = http.Get(srv.URL + "/api/config")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("config: %d", resp.StatusCode)
	}
	resp, _ = http.Get(srv.URL + "/iptv/p?u=http%3A%2F%2Fevil.test%2F&s=forged")
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("unsigned relay must be refused, got %d", resp.StatusCode)
	}
}

func TestArchiveURL(t *testing.T) {
	chans, _ := parseM3U(strings.NewReader(samplePlaylist))
	u, ok := archiveURL(chans[0], 1798494600, 3600)
	if !ok || u != "http://example.test/243/video-1798494600-3600.m3u8?token=T" {
		t.Fatalf("got %q %v", u, ok)
	}
	if _, ok := archiveURL(chans[2], 1, 1); ok {
		t.Fatal("a channel without catchup has no archive")
	}
}

func TestTrackSelection(t *testing.T) {
	body := []byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\ntracks-v1a1a2/mono.m3u8?token=T\n")
	got := string(tracksRe.ReplaceAll(body, []byte("tracks-v${1}a2/")))
	if !strings.Contains(got, "tracks-v1a2/mono.m3u8") {
		t.Fatalf("got %q", got)
	}
}

func TestMSXStartUsesTheAskedAddress(t *testing.T) {
	r := httptest.NewRequest("GET", "http://192.168.1.7:8093/msx/start.json", nil)
	w := httptest.NewRecorder()
	msxStart()(w, r)
	if !strings.Contains(w.Body.String(), `"action":"link:http://192.168.1.7:8093/"`) {
		t.Fatalf("got %s", w.Body.String())
	}
	r = httptest.NewRequest("GET", "http://launcher.test/msx/start.json", nil)
	r.Header.Set("X-Forwarded-Proto", "https")
	w = httptest.NewRecorder()
	msxStart()(w, r)
	if !strings.Contains(w.Body.String(), `"parameter":"content:https://launcher.test/msx/start.json"`) {
		t.Fatalf("got %s", w.Body.String())
	}
}
