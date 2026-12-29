package main

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// diag keeps the last reports TVs send about what their browser decodes and which
// streams failed, so a playback problem can be read from the server instead of guessed.
type diag struct {
	mu      sync.Mutex
	reports []json.RawMessage
}

type diagEntry struct {
	At     int64           `json:"at"`
	Agent  string          `json:"agent"`
	Report json.RawMessage `json:"report"`
}

func (d *diag) add(w http.ResponseWriter, r *http.Request) {
	var report json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&report); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	e, _ := json.Marshal(diagEntry{At: time.Now().Unix(), Agent: r.UserAgent(), Report: report})
	d.mu.Lock()
	d.reports = append(d.reports, e)
	if len(d.reports) > 50 {
		d.reports = d.reports[len(d.reports)-50:]
	}
	d.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (d *diag) list(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	out := append([]json.RawMessage{}, d.reports...)
	d.mu.Unlock()
	writeJSONResp(w, r, out)
}
