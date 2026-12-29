// Command tv-launcher serves a TV home screen for a browser: a dock of web apps,
// a waiting screen, an IPTV player, and a phone page that edits all of it.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

type config struct {
	addr      string
	dataDir   string
	webDir    string
	publicURL string
	seedApps  string
	userAgent string
	mediaURL  string
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	cfg := config{
		addr:      env("LISTEN_ADDR", ":8080"),
		dataDir:   env("DATA_DIR", "/data"),
		webDir:    env("WEB_DIR", "/app/web"),
		publicURL: env("PUBLIC_URL", ""),
		seedApps:  env("SEED_APPS", ""),
		mediaURL:  env("MEDIA_URL", ""),
		userAgent: env("IPTV_USER_AGENT", "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/68.0 Safari/537.36"),
	}

	if err := os.MkdirAll(cfg.dataDir, 0o755); err != nil {
		log.Fatalf("data dir: %v", err)
	}
	hub := newHub()
	st, err := openStore(cfg.dataDir, cfg.seedApps, cfg.mediaURL, hub)
	if err != nil {
		log.Fatalf("store: %v", err)
	}
	key, err := loadKey(filepath.Join(cfg.dataDir, "proxy.key"))
	if err != nil {
		log.Fatalf("proxy key: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	tv := newIPTV(st, hub, cfg.userAgent)
	go tv.loop(ctx)

	srv := &http.Server{
		Addr:              cfg.addr,
		Handler:           newServer(cfg, st, hub, tv, newProxy(key, cfg.userAgent)),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shut)
	}()
	log.Printf("listening on %s", cfg.addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// healthcheck lets the image check itself without curl.
func healthcheck() int {
	addr := env("LISTEN_ADDR", ":8080")
	c := http.Client{Timeout: 3 * time.Second}
	resp, err := c.Get("http://127.0.0.1" + port(addr) + "/healthz")
	if err != nil {
		return 1
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func port(addr string) string {
	for i := len(addr) - 1; i >= 0; i-- {
		if addr[i] == ':' {
			return addr[i:]
		}
	}
	return ":" + addr
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
