// IPTV: live channels browsed by the playlist's own categories, with now/next from the guide.
import { get, put, esc } from '../shared/api.js';
import { state, el, push, pop, menu, ring, toast, fmtTime, fmtDuration, store } from './core.js';
import { icon } from './icons.js';
import { playHLS } from './player.js';
import { qrSVG, manageURL } from './manage-overlay.js';

const ROWS = 11;
const ADULT = /взросл|adult|xxx|18\+/i;
const FAVS = '★ Favorites';
const RECENT = 'Recent';

export function openIPTV() {
  const root = el('div', 'iptv');
  root.innerHTML =
    '<video class="tv-video" playsinline></video>' +
    '<div class="guide"><div class="cats"></div><div class="chans"></div><div class="info"></div></div>' +
    '<div class="banner glass hidden"></div>' +
    '<div class="iptv-empty hidden"></div>';
  const $ = (s) => root.querySelector(s);
  const video = $('.tv-video');

  let all = [];
  let byId = {};
  let groups = [];
  let cats = [];
  let cat = 0;
  let row = 0;
  let col = 1;
  let guideOn = true;
  let playing = null;
  let playingList = null;
  let player = null;
  let bannerTimer = null;
  let nowCache = {};
  let nowTimer = null;
  let infoTimer = null;
  let guideFor = null;
  let guideProgs = [];
  let saveTimer = null;
  // archive is the programme playing from the recording, or null while live.
  let archive = null;
  let seekStep = 0;
  let lastSeek = 0;

  const cfg = () => state.config.iptv;
  const clock24 = () => state.config.settings.clock24;

  async function load() {
    let data;
    try {
      data = await get('/api/iptv/channels');
    } catch (e) {
      return empty('Could not reach the server: ' + e.message);
    }
    groups = data.groups;
    all = data.channels.map((c) => ({ id: c[0], num: c[1], name: c[2], group: c[3], logo: c[4], guide: !!c[5], days: c[6] || 0 }));
    byId = {};
    all.forEach((c) => (byId[c.id] = c));
    const st = data.status;
    if (!cfg().playlistSet) return empty(null);
    if (!all.length) return empty(st.loading ? 'Loading the playlist…' : st.error ? 'The playlist could not be loaded: ' + st.error : 'The playlist has no channels.');
    $('.iptv-empty').classList.add('hidden');
    const first = !cats.length;
    buildCats();
    // Opening starts on the categories: Favorites when there are any, then Recent,
    // otherwise the playlist's first category.
    if (first && !playing) {
      col = 0;
      row = 0;
      cat = cats[0].count ? 0 : cats[1].count ? 1 : Math.min(3, cats.length - 1);
    }
    draw();
  }

  function empty(msg) {
    const box = $('.iptv-empty');
    box.classList.remove('hidden');
    box.innerHTML = msg
      ? '<div class="spinner"></div><p>' + esc(msg) + '</p>'
      : '<div class="qr">' + qrSVG(manageURL()) + '</div><h2>Add your playlist</h2><p>Scan with your phone and paste the playlist address, or the playlist itself. It stays on the server.</p>';
  }

  function buildCats() {
    const hidden = cfg().hiddenGroups || [];
    const favs = cfg().favorites || [];
    const recent = cfg().recent || [];
    cats = [];
    cats.push({ name: FAVS, list: () => favs.map((id) => byId[id]).filter(Boolean) });
    cats.push({ name: RECENT, list: () => recent.map((id) => byId[id]).filter(Boolean) });
    const visible = groups.map((g, i) => ({ g, i })).filter(({ g }) => hidden.indexOf(g) < 0 && (state.config.settings.showAdult || !ADULT.test(g)));
    const allowed = {};
    visible.forEach(({ i }) => (allowed[i] = true));
    cats.push({ name: 'All channels', list: () => all.filter((c) => allowed[c.group]) });
    visible.forEach(({ g, i }) => {
      let cache = null;
      cats.push({ name: g, list: () => cache || (cache = all.filter((c) => c.group === i)) });
    });
    cats.forEach((c) => (c.count = c.list().length));
    cat = Math.min(cat, cats.length - 1);
  }

  const catList = () => (cats[cat] ? cats[cat].list() : []);

  function selectChannel(id) {
    for (let i = 0; i < cats.length; i++) {
      if (i < 3) continue;
      const j = cats[i].list().findIndex((c) => c.id === id);
      if (j >= 0) {
        cat = i;
        row = j;
        return;
      }
    }
  }

  // ------------------------------------------------------------ drawing

  function draw() {
    drawCats();
    drawChans();
    drawInfo();
  }

  function drawCats() {
    const start = Math.max(0, Math.min(cat - 6, cats.length - 14));
    $('.cats').innerHTML =
      '<div class="col-title">Categories</div>' +
      cats
        .slice(start, start + 14)
        .map((c, n) => {
          const i = start + n;
          return '<div class="cat' + (i === cat ? (col === 0 ? ' focus' : ' current') : '') + '" data-i="c' + i + '"><span>' + esc(c.name) + '</span><em>' + c.count + '</em></div>';
        })
        .join('');
  }

  function drawChans() {
    const list = catList();
    row = Math.max(0, Math.min(row, list.length - 1));
    const start = Math.max(0, Math.min(row - Math.floor(ROWS / 2), list.length - ROWS));
    const favs = cfg().favorites || [];
    const now = Date.now() / 1000;
    const visible = list.slice(start, start + ROWS);
    $('.chans').innerHTML =
      '<div class="col-title">' + esc(cats[cat] ? cats[cat].name : '') + ' <em>' + (list.length ? row + 1 + ' / ' + list.length : '') + '</em></div>' +
      (list.length ? '' : '<div class="chan-empty">' + (cats[cat] && cats[cat].name === FAVS ? 'Hold OK on a channel, or press the yellow button, to add it here.' : cats[cat] && cats[cat].name === RECENT ? 'Channels you watch appear here.' : 'No channels') + '</div>') +
      visible
        .map((c, n) => {
          const i = start + n;
          const p = nowCache[c.id] && nowCache[c.id].progs[0];
          const pct = p ? Math.max(0, Math.min(100, ((now - p.s) / (p.e - p.s)) * 100)) : 0;
          return (
            '<div class="chan' + (i === row ? (col === 1 ? ' focus' : ' current') : '') + (playing && playing.id === c.id ? ' playing' : '') + '" data-i="r' + i + '">' +
            '<div class="chan-num">' + c.num + '</div>' +
            '<div class="chan-logo">' + (c.logo ? '<img src="' + esc(c.logo) + '" alt="" onerror="this.remove()">' : '') + '</div>' +
            '<div class="chan-text"><div class="chan-name">' + esc(c.name) + (favs.indexOf(c.id) >= 0 ? ' <b>★</b>' : '') + '</div>' +
            '<div class="chan-now">' + (p ? esc(p.t) : c.guide ? '' : '&nbsp;') + '</div>' +
            (p ? '<div class="bar"><i style="width:' + pct + '%"></i></div>' : '') +
            '</div></div>'
          );
        })
        .join('');
    fetchNow(visible);
  }

  function drawInfo() {
    const c = catList()[row];
    const box = $('.info');
    if (!c) {
      box.innerHTML = '';
      return;
    }
    const now = Date.now() / 1000;
    const progs = guideFor === c.id ? guideProgs : (nowCache[c.id] && nowCache[c.id].progs) || [];
    const cur = progs.find((p) => p.s <= now && p.e > now);
    const later = progs.filter((p) => p.s > now).slice(0, 6);
    box.innerHTML =
      '<div class="info-head">' +
      (c.logo ? '<img class="info-logo" src="' + esc(c.logo) + '" alt="" onerror="this.remove()">' : '') +
      '<div><div class="info-name">' + esc(c.name) + '</div><div class="info-group">' + esc(groups[c.group] || '') + ' · ' + c.num + '</div></div></div>' +
      (cur
        ? '<div class="info-now"><div class="info-label">Now · ' + fmtTime(cur.s, clock24()) + ' – ' + fmtTime(cur.e, clock24()) + '</div>' +
          '<div class="info-title">' + esc(cur.t) + '</div>' +
          '<div class="bar big"><i style="width:' + Math.min(100, ((now - cur.s) / (cur.e - cur.s)) * 100) + '%"></i></div>' +
          (cur.d ? '<div class="info-desc">' + esc(cur.d) + '</div>' : '') +
          '</div>'
        : '<div class="info-label">' + (c.guide ? 'Loading the guide…' : 'No guide for this channel') + '</div>') +
      later.map((p) => '<div class="info-next"><span>' + fmtTime(p.s, clock24()) + '</span>' + esc(p.t) + '</div>').join('') +
      '<div class="info-keys">OK watch · Hold OK for favorites' + (c.days ? ', archive' : '') + ' · Back ' + (playing ? 'to the picture' : 'home') + '</div>';
    clearTimeout(infoTimer);
    if (c.guide && guideFor !== c.id) {
      infoTimer = setTimeout(() => {
        get('/api/iptv/guide?id=' + encodeURIComponent(c.id)).then((ps) => {
          guideFor = c.id;
          guideProgs = ps || [];
          if (guideOn && catList()[row] === c) drawInfo();
        }, () => {});
      }, 250);
    }
  }

  function fetchNow(list) {
    const now = Date.now() / 1000;
    const need = list.filter((c) => c.guide && (!nowCache[c.id] || nowCache[c.id].until < now)).map((c) => c.id);
    if (!need.length) return;
    clearTimeout(nowTimer);
    nowTimer = setTimeout(() => {
      get('/api/iptv/now?ids=' + need.map(encodeURIComponent).join(',')).then((res) => {
        need.forEach((id) => {
          const progs = res[id] || [];
          nowCache[id] = { progs, until: progs[0] ? progs[0].e : now + 600 };
        });
        if (guideOn) {
          drawChans();
          drawInfo();
        }
        if (playing && need.indexOf(playing.id) >= 0) banner();
      }, () => {});
    }, 150);
  }

  // ------------------------------------------------------------ playback

  // tune plays a channel live, or with `prog` a programme from its archive. The audio
  // track picked for a channel is remembered on this TV.
  function tune(c, list, prog) {
    if (!c) return;
    if (player) player.stop();
    playing = c;
    playingList = list || playingList || catList();
    archive = prog || null;
    const audio = store('audio:' + c.id);
    let url = prog
      ? '/iptv/archive/' + encodeURIComponent(c.id) + '.m3u8?start=' + prog.s + '&end=' + prog.e
      : '/iptv/live/' + encodeURIComponent(c.id) + '.m3u8';
    if (audio) url += (url.indexOf('?') < 0 ? '?' : '&') + 'audio=' + audio;
    player = playHLS(video, url, (why) => toast(c.name + ' is unavailable (' + why + ')'));
    video.onended = () => {
      if (!archive) return;
      toast('End of the recording');
      tune(playing, playingList);
    };
    banner();
    remember(c.id);
  }

  // Held Left/Right speed up through a recording: 30 s, then 1 and 5 minutes.
  function seek(dir) {
    const now = Date.now();
    seekStep = now - lastSeek < 400 ? seekStep + 1 : 0;
    lastSeek = now;
    const s = seekStep < 5 ? 30 : seekStep < 12 ? 60 : 300;
    video.currentTime = Math.max(0, Math.min((video.duration || 0) - 2, video.currentTime + dir * s));
    banner();
  }

  function currentProg(c) {
    const now = Date.now() / 1000;
    const progs = guideFor === c.id ? guideProgs : (nowCache[c.id] && nowCache[c.id].progs) || [];
    return progs.find((p) => p.s <= now && p.e > now);
  }

  // channelRing is the hold-OK circle: favorite, archive, from the start, audio track.
  function channelRing(c) {
    if (!c) return;
    const fav = (cfg().favorites || []).indexOf(c.id) >= 0;
    const opts = [
      { dir: 'up', icon: icon(fav ? 'star' : 'starOutline'), label: fav ? 'Remove from\nfavorites' : 'Add to\nfavorites', run: () => toggleFav(c) },
    ];
    if (c.days) {
      opts.push({ dir: 'left', icon: icon('archive'), label: 'Archive', run: () => openArchive(c) });
      const cur = currentProg(c);
      if (cur) opts.push({ dir: 'right', icon: icon('restart'), label: 'From the\nstart', run: () => { tune(c, catList(), cur); showGuide(false); } });
    }
    const tracks = playing && playing.id === c.id && player ? audioChoices() : [];
    if (tracks.length > 1) opts.push({ dir: 'down', icon: icon('tracks'), label: 'Audio', run: () => menu('Audio', tracks) });
    ring(opts, { hint: c.name });
  }

  // audioChoices lists the playing stream's audio tracks as menu items.
  function audioChoices() {
    const n = player.flussonicAudio();
    if (n > 1) {
      const cur = store('audio:' + playing.id) || 1;
      const items = [];
      for (let i = 1; i <= n; i++) {
        items.push({
          label: 'Audio ' + i + (i === cur ? ' ✓' : ''),
          run: () => {
            store('audio:' + playing.id, i);
            const at = archive ? video.currentTime : 0;
            tune(playing, playingList, archive);
            if (at) video.addEventListener('loadedmetadata', function back() { video.removeEventListener('loadedmetadata', back); video.currentTime = at; });
          },
        });
      }
      return items;
    }
    return player.audio().map((t, i) => ({ label: t.label + (t.on ? ' ✓' : ''), run: () => player.setAudio(i) }));
  }

  // openArchive lists a channel's past programmes by day; OK plays one from the recording.
  function openArchive(c) {
    const box = el('div', 'overlay');
    box.innerHTML = '<div class="archive glass"><div class="archive-head"></div><div class="archive-days"></div><div class="archive-list"></div><div class="archive-keys">◀ ▶ day · OK watch · Back close</div></div>';
    const q = (sel) => box.querySelector(sel);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = [];
    for (let d = 0; d <= Math.min(c.days, 7); d++) days.push(today.getTime() / 1000 - d * 86400);
    let day = 0;
    let progs = [];
    let i = 0;
    let loading = true;

    function label(t, n) {
      if (n === 0) return 'Today';
      if (n === 1) return 'Yesterday';
      return new Date(t * 1000).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    }

    function draw() {
      q('.archive-head').innerHTML = '<span>Archive</span> ' + esc(c.name);
      q('.archive-days').innerHTML = days.map((t, n) => '<span class="' + (n === day ? 'on' : '') + '">' + label(t, n) + '</span>').join('');
      const listEl = q('.archive-list');
      if (loading) return (listEl.innerHTML = '<div class="spinner"></div>');
      if (!progs.length) return (listEl.innerHTML = '<div class="chan-empty">' + (c.guide ? 'Nothing recorded on this day.' : 'This channel has no guide, so its archive cannot be listed.') + '</div>');
      const start = Math.max(0, Math.min(i - 4, progs.length - 9));
      listEl.innerHTML = progs
        .slice(start, start + 9)
        .map((p, n) => {
          const k = start + n;
          const live = p.e > Date.now() / 1000;
          return '<div class="arch' + (k === i ? ' focus' : '') + '" data-i="' + k + '"><span>' + fmtTime(p.s, clock24()) + '</span><b>' + esc(p.t) + '</b><em>' + (live ? 'on now' : fmtDuration(p.e - p.s)) + '</em></div>';
        })
        .join('');
    }

    function load() {
      loading = true;
      draw();
      const from = days[day];
      get('/api/iptv/guide?id=' + encodeURIComponent(c.id) + '&from=' + from + '&to=' + (from + 86400)).then((ps) => {
        const now = Date.now() / 1000;
        const oldest = now - c.days * 86400;
        progs = (ps || []).filter((p) => p.s < now && p.s >= oldest && p.s >= from);
        // Today opens on the show airing now; earlier days on their last show.
        i = Math.max(0, progs.length - 1);
        loading = false;
        draw();
      }, () => {
        progs = [];
        loading = false;
        draw();
      });
    }

    function watch(n) {
      const p = progs[n];
      if (!p) return;
      pop(scr);
      tune(c, catList(), p);
      showGuide(false);
    }

    const scr = {
      el: box,
      idleOK: () => true,
      onShow: load,
      onKey(k) {
        if (k === 'back') return pop(scr);
        if (k === 'left' && day < days.length - 1) {
          day++;
          return load();
        }
        if (k === 'right' && day > 0) {
          day--;
          return load();
        }
        if (k === 'up' && i > 0) i--;
        else if (k === 'down' && i < progs.length - 1) i++;
        else if (k === 'pageup') i = Math.max(0, i - 9);
        else if (k === 'pagedown') i = Math.min(progs.length - 1, i + 9);
        else if (k === 'enter') return watch(i);
        draw();
      },
      onPoint(t) {
        i = +t.dataset.i;
        draw();
      },
      onClick(t) {
        watch(+t.dataset.i);
      },
    };
    push(scr);
  }

  function zap(d) {
    if (!playing || !playingList || !playingList.length) return;
    archive = null;
    let i = playingList.findIndex((c) => c.id === playing.id);
    i = (i + d + playingList.length) % playingList.length;
    tune(playingList[i], playingList);
  }

  function banner() {
    if (!playing) return;
    const b = $('.banner');
    const now = Date.now() / 1000;
    if (archive) {
      const d = video.duration || archive.e - archive.s;
      b.innerHTML =
        '<div class="banner-num">' + playing.num + '</div>' +
        (playing.logo ? '<img src="' + esc(playing.logo) + '" alt="" onerror="this.remove()">' : '') +
        '<div class="banner-text"><div class="banner-name"><span class="badge">Archive</span>' + esc(playing.name) + '</div>' +
        '<div class="banner-now">' + new Date(archive.s * 1000).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + fmtTime(archive.s, clock24()) + ' ' + esc(archive.t) + '</div>' +
        '<div class="bar"><i style="width:' + Math.min(100, (video.currentTime / d) * 100) + '%"></i></div>' +
        '<div class="banner-next">' + fmtDuration(video.currentTime) + ' / ' + fmtDuration(d) + (video.paused ? '   ❚❚' : '') + '   ·   ◀ ▶ seek · OK pause · ▲ ▼ live channels</div>' +
        '</div><div class="banner-clock">' + fmtTime(now, clock24()) + '</div>';
      if (!guideOn) {
        b.classList.remove('hidden');
        clearTimeout(bannerTimer);
        bannerTimer = setTimeout(() => !video.paused && b.classList.add('hidden'), 5000);
      }
      return;
    }
    const progs = (nowCache[playing.id] && nowCache[playing.id].progs) || [];
    if (playing.guide && !nowCache[playing.id]) fetchNow([playing]);
    const cur = progs[0];
    const next = progs[1];
    b.innerHTML =
      '<div class="banner-num">' + playing.num + '</div>' +
      (playing.logo ? '<img src="' + esc(playing.logo) + '" alt="" onerror="this.remove()">' : '') +
      '<div class="banner-text"><div class="banner-name">' + esc(playing.name) + '</div>' +
      (cur ? '<div class="banner-now">' + fmtTime(cur.s, clock24()) + ' ' + esc(cur.t) + '</div><div class="bar"><i style="width:' + Math.min(100, ((now - cur.s) / (cur.e - cur.s)) * 100) + '%"></i></div>' : '') +
      (next ? '<div class="banner-next">Next ' + fmtTime(next.s, clock24()) + ' ' + esc(next.t) + '</div>' : '') +
      '</div><div class="banner-clock">' + fmtTime(now, clock24()) + '</div>';
    if (!guideOn) {
      b.classList.remove('hidden');
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => b.classList.add('hidden'), 5000);
    }
  }

  function remember(id) {
    const recent = [id].concat((cfg().recent || []).filter((x) => x !== id)).slice(0, 30);
    cfg().recent = recent;
    cfg().last = id;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => put('/api/config', { iptv: { recent, last: id } }).catch(() => {}), 2000);
  }

  function toggleFav(c) {
    if (!c) return;
    const favs = (cfg().favorites || []).slice();
    const i = favs.indexOf(c.id);
    if (i >= 0) favs.splice(i, 1);
    else favs.push(c.id);
    cfg().favorites = favs;
    toast(i >= 0 ? 'Removed from favorites' : 'Added to favorites');
    put('/api/config', { iptv: { favorites: favs } }).catch((e) => toast(e.message));
    rebuildKeeping();
    draw();
  }

  // rebuildKeeping refreshes Favorites and Recent without moving off the open category.
  function rebuildKeeping() {
    const name = cats[cat] && cats[cat].name;
    buildCats();
    cat = Math.max(0, cats.findIndex((x) => x.name === name));
  }

  function showGuide(on) {
    guideOn = on;
    $('.guide').classList.toggle('hidden', !on);
    if (on) {
      $('.banner').classList.add('hidden');
      rebuildKeeping();
      draw();
    } else banner();
  }

  // ------------------------------------------------------------ keys

  const screen = {
    el: root,
    idleOK: () => !playing,
    onShow: load,
    onHide() {
      if (player) player.stop();
      clearTimeout(bannerTimer);
    },
    refresh() {
      if (all.length && cfg().playlistSet) {
        rebuildKeeping();
        if (guideOn) draw();
      } else load();
    },
    reload: load,
    onKey(k) {
      if (!all.length) {
        if (k === 'back') pop(screen);
        return;
      }
      if (!guideOn && archive) {
        if (k === 'left' || k === 'rw') seek(-1);
        else if (k === 'right' || k === 'ff') seek(1);
        else if (k === 'enter' || k === 'play' || k === 'pause') {
          if (video.paused) video.play();
          else video.pause();
          banner();
        } else if (k === 'up' || k === 'pageup') zap(-1);
        else if (k === 'down' || k === 'pagedown') zap(1);
        else if (k === 'hold') channelRing(playing);
        else if (k === 'back') {
          selectFromPlaying();
          showGuide(true);
        }
        return;
      }
      if (!guideOn) {
        if (k === 'up' || k === 'pageup') zap(-1);
        else if (k === 'down' || k === 'pagedown') zap(1);
        else if (k === 'back') pop(screen);
        else if (k === 'enter' || k === 'left' || k === 'right') {
          selectFromPlaying();
          showGuide(true);
        } else if (k === 'hold') channelRing(playing);
        else if (k === 'yellow') toggleFav(playing);
        else if (k === 'info') banner();
        return;
      }
      const list = catList();
      if (k === 'back') {
        if (playing) showGuide(false);
        else pop(screen);
        return;
      }
      if (col === 0) {
        if (k === 'up') cat = Math.max(0, cat - 1);
        else if (k === 'down') cat = Math.min(cats.length - 1, cat + 1);
        else if (k === 'pageup') cat = Math.max(0, cat - 10);
        else if (k === 'pagedown') cat = Math.min(cats.length - 1, cat + 10);
        else if (k === 'right' || k === 'enter') col = 1;
        if (k !== 'right' && k !== 'enter') row = 0;
      } else {
        if (k === 'up') row = (row - 1 + list.length) % list.length;
        else if (k === 'down') row = (row + 1) % list.length;
        else if (k === 'pageup') row = Math.max(0, row - ROWS);
        else if (k === 'pagedown') row = Math.min(list.length - 1, row + ROWS);
        else if (k === 'left') col = 0;
        else if (k === 'enter' && list[row]) {
          tune(list[row], list);
          showGuide(false);
          return;
        } else if (k === 'hold') return channelRing(list[row]);
        else if (k === 'yellow') return toggleFav(list[row]);
      }
      draw();
    },
    onPoint(t) {
      const id = t.dataset.i;
      if (id[0] === 'c') {
        col = 0;
        cat = +id.slice(1);
        row = 0;
      } else {
        col = 1;
        row = +id.slice(1);
      }
      draw();
    },
    onClick(t) {
      if (t.dataset.i[0] === 'r') screen.onKey('enter');
      else {
        col = 1;
        draw();
      }
    },
  };

  function selectFromPlaying() {
    if (!playing) return;
    const j = catList().findIndex((c) => c.id === playing.id);
    if (j >= 0) row = j;
    else selectChannel(playing.id);
    col = 1;
  }

  current = screen;
  push(screen);
}

let current = null;

// iptvUpdated is called when the server finishes loading a playlist or guide.
export function iptvUpdated() {
  if (current && current.el.parentNode) current.reload();
}

export function iptvConfigChanged() {
  if (current && current.el.parentNode) current.refresh();
}

