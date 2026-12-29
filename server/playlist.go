package main

import (
	"bufio"
	"hash/fnv"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

type Channel struct {
	ID    string
	Num   int
	Name  string
	Group string
	URL   string
	Logo  string
	TvgID string
	// TvgName is the name the guide knows the channel by, when the playlist gives one.
	TvgName string
	// Catchup is the archive scheme ("flussonic"), and CatchupDays how far back it reaches.
	Catchup     string
	CatchupDays int
}

var attrRe = regexp.MustCompile(`([a-zA-Z0-9-]+)="([^"]*)"`)

// parseM3U reads an extended M3U playlist. Groups keep the order the playlist
// first names them in, which is the order its author meant them to be browsed.
func parseM3U(r io.Reader) (chans []Channel, groups []string) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	seenGroup := map[string]bool{}
	seenID := map[string]int{}
	var cur *Channel
	var extGroup string
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case line == "":
		case strings.HasPrefix(line, "#EXTINF"):
			c := Channel{}
			head, name := line, ""
			if i := firstUnquotedComma(line); i >= 0 {
				head, name = line[:i], strings.TrimSpace(line[i+1:])
			}
			for _, m := range attrRe.FindAllStringSubmatch(head, -1) {
				switch strings.ToLower(m[1]) {
				case "group-title":
					c.Group = strings.TrimSpace(m[2])
				case "tvg-logo":
					c.Logo = m[2]
				case "tvg-id":
					c.TvgID = m[2]
				case "tvg-name":
					c.TvgName = strings.TrimSpace(m[2])
				case "catchup", "catchup-type":
					c.Catchup = strings.ToLower(strings.TrimSpace(m[2]))
				case "catchup-days", "timeshift":
					if n, err := strconv.Atoi(strings.TrimSpace(m[2])); err == nil && n > c.CatchupDays {
						c.CatchupDays = n
					}
				}
			}
			c.Name = name
			if c.Name == "" {
				c.Name = c.TvgName
			}
			cur = &c
		case strings.HasPrefix(line, "#EXTGRP:"):
			extGroup = strings.TrimSpace(line[len("#EXTGRP:"):])
		case strings.HasPrefix(line, "#"):
		default:
			if cur == nil {
				continue
			}
			c := *cur
			cur = nil
			c.URL = line
			if c.Group == "" {
				c.Group = extGroup
			}
			if c.Group == "" {
				c.Group = "Other"
			}
			if !seenGroup[c.Group] {
				seenGroup[c.Group] = true
				groups = append(groups, c.Group)
			}
			// The ID survives a playlist refresh, so favorites keep pointing at the same channel.
			id := channelID(c.Group, c.Name)
			if n := seenID[id]; n > 0 {
				seenID[id]++
				id += "-" + strconv.Itoa(n)
			} else {
				seenID[id] = 1
			}
			c.ID = id
			c.Num = len(chans) + 1
			chans = append(chans, c)
		}
	}
	return chans, groups
}

// firstUnquotedComma finds where the display name starts: after the first comma
// outside the attribute list, since names and titles may contain commas.
func firstUnquotedComma(s string) int {
	in := false
	for i, r := range s {
		switch r {
		case '"':
			in = !in
		case ',':
			if !in {
				return i
			}
		}
	}
	return -1
}

var playlistNameRe = regexp.MustCompile(`([^/]+)\.m3u8$`)

// archiveURL turns a live address into a recording of [start, start+dur): flussonic
// serves .../video.m3u8 as live and .../video-<start>-<duration>.m3u8 as a VOD of that span.
func archiveURL(c Channel, start, dur int64) (string, bool) {
	if c.CatchupDays == 0 || (c.Catchup != "flussonic" && c.Catchup != "fs" && c.Catchup != "") {
		return "", false
	}
	path, query := c.URL, ""
	if i := strings.IndexByte(path, '?'); i >= 0 {
		path, query = path[:i], path[i:]
	}
	if !playlistNameRe.MatchString(path) {
		return "", false
	}
	path = playlistNameRe.ReplaceAllString(path, "${1}-"+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(dur, 10)+".m3u8")
	return path + query, true
}

func channelID(group, name string) string {
	h := fnv.New64a()
	h.Write([]byte(group))
	h.Write([]byte{0})
	h.Write([]byte(name))
	return strconv.FormatUint(h.Sum64(), 36)
}

var (
	shiftRe   = regexp.MustCompile(`\s*\+\s*(\d{1,2})\s*$`)
	bracketRe = regexp.MustCompile(`\[[^\]]*\]|\([^)]*\)`)
	qualityRe = regexp.MustCompile(`(?i)\b(hd|fhd|uhd|sd|4k|hevc|h265|orig|original)\b`)
)

// splitShift turns "Первый канал +2" into ("Первый канал", 2): a time-shifted copy
// whose guide is the base channel's, two hours later.
func splitShift(name string) (string, int) {
	m := shiftRe.FindStringSubmatchIndex(name)
	if m == nil {
		return name, 0
	}
	h, _ := strconv.Atoi(name[m[2]:m[3]])
	return name[:m[0]], h
}

// normName folds the spellings a playlist and a guide use for one channel.
func normName(s string) string {
	s = strings.ToLower(s)
	s = strings.ReplaceAll(s, "ё", "е")
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// fillerWords carry no identity: "РБК-ТВ" and "РБК" are one channel.
var fillerWords = map[string]bool{"tv": true, "тв": true, "канал": true, "channel": true, "телеканал": true}

// nameKeys returns the lookup keys for a channel name, most specific first; the
// last ignores word order and filler, so "Планета РТР" finds "РТР-Планета [EU]".
func nameKeys(name string) []string {
	keys := []string{normName(name)}
	add := func(k string) {
		if k == "" {
			return
		}
		for _, have := range keys {
			if have == k {
				return
			}
		}
		keys = append(keys, k)
	}
	loose := bracketRe.ReplaceAllString(name, " ")
	loose = qualityRe.ReplaceAllString(loose, " ")
	add(normName(loose))

	var words []string
	for _, w := range strings.FieldsFunc(strings.ToLower(loose), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		w = strings.ReplaceAll(w, "ё", "е")
		if !fillerWords[w] {
			words = append(words, w)
		}
	}
	if len(words) > 0 {
		sort.Strings(words)
		add("~" + strings.Join(words, " "))
	}
	return keys
}
