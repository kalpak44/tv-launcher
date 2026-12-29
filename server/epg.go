package main

import (
	"encoding/xml"
	"io"
	"strings"
	"time"
)

type Prog struct {
	Start int64  `json:"s"`
	Stop  int64  `json:"e"`
	Title string `json:"t"`
	Desc  string `json:"d,omitempty"`
}

// guideMatch says which guide channel a playlist channel reads, and how many
// hours its programmes are shifted.
type guideMatch struct {
	epgID string
	shift int
}

// parseEPG streams an XMLTV guide, which can be hundreds of megabytes, and keeps
// only the channels the playlist plays and the programmes inside [from, to).
// Guides list every <channel> before the first <programme>, so matching happens
// once, when the first programme arrives.
//
// Descriptions are kept only for programmes ending after descFrom: the archive lists past
// shows by title, and five days of descriptions would double the guide's memory.
func parseEPG(r io.Reader, chans []Channel, from, to, descFrom time.Time) (map[string]guideMatch, map[string]string, map[string][]Prog, error) {
	dec := xml.NewDecoder(r)
	dec.Strict = false
	dec.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }

	byKey := map[string]string{}
	byID := map[string]bool{}
	icons := map[string]string{}
	var matches map[string]guideMatch
	wanted := map[string]int{}
	progs := map[string][]Prog{}

	fromU, toU, descU := from.Unix(), to.Unix(), descFrom.Unix()
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, nil, err
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "channel":
			var c struct {
				ID    string   `xml:"id,attr"`
				Names []string `xml:"display-name"`
				Icon  struct {
					Src string `xml:"src,attr"`
				} `xml:"icon"`
			}
			if err := dec.DecodeElement(&c, &se); err != nil {
				return nil, nil, nil, err
			}
			byID[c.ID] = true
			if c.Icon.Src != "" {
				icons[c.ID] = c.Icon.Src
			}
			for _, n := range c.Names {
				for _, k := range nameKeys(strings.TrimSpace(n)) {
					if _, dup := byKey[k]; !dup {
						byKey[k] = c.ID
					}
				}
			}
		case "programme":
			if matches == nil {
				matches = matchChannels(chans, byKey, byID)
				for _, m := range matches {
					if cur, ok := wanted[m.epgID]; !ok || m.shift > cur {
						wanted[m.epgID] = m.shift
					}
				}
			}
			id := attr(se, "channel")
			maxShift, ok := wanted[id]
			if !ok {
				if err := dec.Skip(); err != nil {
					return nil, nil, nil, err
				}
				continue
			}
			start, err1 := parseXMLTVTime(attr(se, "start"))
			stop, err2 := parseXMLTVTime(attr(se, "stop"))
			// A shifted copy airs later, so its window reaches further into the guide's past.
			if err1 != nil || err2 != nil || stop.Unix() <= fromU-int64(maxShift)*3600 || start.Unix() >= toU {
				if err := dec.Skip(); err != nil {
					return nil, nil, nil, err
				}
				continue
			}
			var p struct {
				Title string `xml:"title"`
				Desc  string `xml:"desc"`
			}
			if err := dec.DecodeElement(&p, &se); err != nil {
				return nil, nil, nil, err
			}
			pr := Prog{Start: start.Unix(), Stop: stop.Unix(), Title: strings.TrimSpace(p.Title)}
			if stop.Unix()+int64(maxShift)*3600 > descU {
				pr.Desc = truncate(strings.TrimSpace(p.Desc), 400)
			}
			progs[id] = append(progs[id], pr)
		}
	}
	if matches == nil {
		matches = matchChannels(chans, byKey, byID)
	}
	return matches, icons, progs, nil
}

func matchChannels(chans []Channel, byKey map[string]string, byID map[string]bool) map[string]guideMatch {
	out := map[string]guideMatch{}
	for _, c := range chans {
		if c.TvgID != "" && byID[c.TvgID] {
			out[c.ID] = guideMatch{epgID: c.TvgID}
			continue
		}
		if m, ok := lookup(byKey, c.TvgName, c.Name); ok {
			out[c.ID] = m
		}
	}
	return out
}

func lookup(byKey map[string]string, names ...string) (guideMatch, bool) {
	for _, n := range names {
		if n == "" {
			continue
		}
		for _, k := range nameKeys(n) {
			if id, ok := byKey[k]; ok {
				return guideMatch{epgID: id}, true
			}
		}
		if base, h := splitShift(n); h > 0 {
			for _, k := range nameKeys(base) {
				if id, ok := byKey[k]; ok {
					return guideMatch{epgID: id, shift: h}, true
				}
			}
		}
	}
	return guideMatch{}, false
}

func attr(se xml.StartElement, name string) string {
	for _, a := range se.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

func parseXMLTVTime(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	if len(s) > 14 {
		return time.Parse("20060102150405 -0700", s)
	}
	return time.ParseInLocation("20060102150405", s, time.UTC)
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
