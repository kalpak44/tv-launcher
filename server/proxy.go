package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// proxy relays IPTV streams through the server. The streams are plain http, which
// a page served over https may not load, and their hosts change between redirects,
// so instead of a host allowlist every forwarded URL carries an HMAC only this
// server can mint: it relays what its own playlists pointed at, nothing else.
type proxy struct {
	key    []byte
	ua     string
	client *http.Client
}

func loadKey(path string) ([]byte, error) {
	if b, err := os.ReadFile(path); err == nil && len(b) == 32 {
		return b, nil
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	return b, os.WriteFile(path, b, 0o600)
}

func newProxy(key []byte, ua string) *proxy {
	tr := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
		ResponseHeaderTimeout: 15 * time.Second,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
	}
	return &proxy{key: key, ua: ua, client: &http.Client{Transport: tr}}
}

func (p *proxy) sign(u string) string {
	m := hmac.New(sha256.New, p.key)
	m.Write([]byte(u))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))[:22]
}

func (p *proxy) link(u string) string {
	return "/iptv/p?u=" + url.QueryEscape(u) + "&s=" + p.sign(u)
}

func (p *proxy) relay(w http.ResponseWriter, r *http.Request) {
	u := r.URL.Query().Get("u")
	if u == "" || !hmac.Equal([]byte(p.sign(u)), []byte(r.URL.Query().Get("s"))) {
		http.Error(w, "bad signature", http.StatusForbidden)
		return
	}
	p.forward(w, r, u)
}

func (p *proxy) forward(w http.ResponseWriter, r *http.Request, target string) {
	p.forwardTrack(w, r, target, 0)
}

// forwardTrack relays a channel's playlist with one audio track picked: flussonic names a
// rendition tracks-v1a1a2 when it carries both audio tracks, and tracks-v1a2 serves the
// second alone. Zero leaves the playlist as the provider sent it.
func (p *proxy) forwardTrack(w http.ResponseWriter, r *http.Request, target string, audio int) {
	pu, err := url.Parse(target)
	if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") {
		http.Error(w, "unsupported stream URL", http.StatusBadRequest)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	req.Header.Set("User-Agent", p.ua)
	if rg := r.Header.Get("Range"); rg != "" {
		req.Header.Set("Range", rg)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			http.Error(w, "upstream: "+err.Error(), http.StatusBadGateway)
		}
		return
	}
	defer resp.Body.Close()

	ct := resp.Header.Get("Content-Type")
	if isPlaylist(ct, resp.Request.URL.Path) && resp.StatusCode == http.StatusOK {
		body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		if err != nil {
			http.Error(w, "upstream: "+err.Error(), http.StatusBadGateway)
			return
		}
		if audio > 0 {
			body = tracksRe.ReplaceAll(body, []byte("tracks-v${1}a"+strconv.Itoa(audio)+"/"))
		}
		out := p.rewrite(body, resp.Request.URL)
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(out)
		return
	}
	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

func isPlaylist(ct, path string) bool {
	ct = strings.ToLower(ct)
	return strings.Contains(ct, "mpegurl") || strings.HasSuffix(strings.ToLower(path), ".m3u8")
}

var (
	uriAttrRe = regexp.MustCompile(`URI="([^"]*)"`)
	tracksRe  = regexp.MustCompile(`tracks-v(\d+)(?:a\d+)+/`)
)

// rewrite points every URI in an HLS playlist back at this proxy, resolved against
// the URL the playlist was finally served from, after redirects.
func (p *proxy) rewrite(body []byte, base *url.URL) []byte {
	resolve := func(ref string) string {
		u, err := base.Parse(strings.TrimSpace(ref))
		if err != nil {
			return ref
		}
		return p.link(u.String())
	}
	var out bytes.Buffer
	sc := bufio.NewScanner(bytes.NewReader(body))
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.TrimSpace(line) == "":
		case strings.HasPrefix(line, "#"):
			line = uriAttrRe.ReplaceAllStringFunc(line, func(m string) string {
				return `URI="` + resolve(uriAttrRe.FindStringSubmatch(m)[1]) + `"`
			})
		default:
			line = resolve(line)
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	return out.Bytes()
}
