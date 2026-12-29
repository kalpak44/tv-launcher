// IPTV: live channels browsed by the playlist's own categories, with now/next from the guide.
import { get, put, esc } from '../shared/api.js';
import { state, el, push, pop, toast, fmtTime } from './core.js';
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
    all = data.channels.map((c) => ({ id: c[0], num: c[1], name: c[2], group: c[3], logo: c[4], guide: !!c[5] }));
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
      '<div class="info-keys">OK watch · Hold OK ★ favorite · Back ' + (playing ? 'to the picture' : 'home') + '</div>';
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

  function tune(c, list) {
    if (!c) return;
    if (player) player.stop();
    playing = c;
    playingList = list || catList();
    player = playHLS(video, '/iptv/live/' + encodeURIComponent(c.id) + '.m3u8', (why) => toast(c.name + ' is unavailable (' + why + ')'));
    banner();
    remember(c.id);
  }

  function zap(d) {
    if (!playing || !playingList || !playingList.length) return;
    let i = playingList.findIndex((c) => c.id === playing.id);
    i = (i + d + playingList.length) % playingList.length;
    tune(playingList[i], playingList);
  }

  function banner() {
    if (!playing) return;
    const b = $('.banner');
    const now = Date.now() / 1000;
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
      if (!guideOn) {
        if (k === 'up' || k === 'pageup') zap(-1);
        else if (k === 'down' || k === 'pagedown') zap(1);
        else if (k === 'back') pop(screen);
        else if (k === 'enter' || k === 'left' || k === 'right') {
          selectFromPlaying();
          showGuide(true);
        } else if (k === 'hold' || k === 'yellow') toggleFav(playing);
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
        } else if (k === 'hold' || k === 'yellow') return toggleFav(list[row]);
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

