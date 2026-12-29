// Home: clock and greeting, a dock of apps over rotating wallpapers.
import { put, esc, isURL, nameFromURL } from '../shared/api.js';
import { state, el, push, pop, menu, toast, onConfig, fmtTime } from './core.js';
import { manageOverlay } from './manage-overlay.js';
import { openIPTV } from './iptv.js';
import { openMedia } from './media.js';
import { wallpapers } from './wallpapers.js';

const WALL_MS = 10 * 60 * 1000;

const GLYPHS = {
  iptv:
    '<svg viewBox="0 0 64 64"><rect x="8" y="18" width="48" height="32" rx="5" fill="none" stroke="#fff" stroke-width="4"/><path d="M24 8l8 9 8-9" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M27 28v12l10-6z" fill="#fff"/></svg>',
  media:
    '<svg viewBox="0 0 64 64"><path d="M8 18a4 4 0 0 1 4-4h14l5 6h21a4 4 0 0 1 4 4v24a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/><path d="M28 29v13l11-6.5z" fill="#fff"/></svg>',
  add: '<svg viewBox="0 0 64 64"><path d="M32 16v32M16 32h32" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>',
};

export function homeScreen() {
  const root = el('div', 'home');
  root.innerHTML =
    '<div class="walls"><div class="wall"></div><div class="wall"></div></div>' +
    '<div class="glow"></div><div class="scrim"></div>' +
    '<div class="home-top">' +
    '  <div class="when"><div class="greet"></div><div class="clock"></div><div class="date"></div></div>' +
    '  <div class="pills"><div class="pill" data-i="pill">Manage from phone</div></div>' +
    '</div>' +
    '<div class="home-bottom"><div class="title-row"><div class="app-title"></div><div class="move-hint">◀ ▶  Move     OK  Done</div></div><div class="dock glass"></div><div class="dock-hint"></div></div>';

  const $ = (s) => root.querySelector(s);
  const walls = root.querySelectorAll('.wall');
  const dock = $('.dock');
  let focus = 0;
  let zone = 'dock';
  let moving = -1;
  let wallIdx = -1;
  let wallFront = 0;
  let wallTimer = null;
  let clockTimer = null;

  const apps = () => (state.config && state.config.apps) || [];

  function tiles() {
    return apps().concat([{ id: '+', name: 'Add apps', kind: 'add', color: '#3a3f47' }]);
  }

  function glyph(a) {
    if (a.icon) return '<img src="' + esc(a.icon) + '" alt="" onerror="this.style.display=\'none\';this.nextSibling.style.display=\'block\'"><span class="mono" style="display:none">' + esc((a.name || '?').charAt(0)) + '</span>';
    if (GLYPHS[a.kind]) return GLYPHS[a.kind];
    return '<span class="mono">' + esc((a.name || '?').charAt(0)) + '</span>';
  }

  function drawDock() {
    const t = tiles();
    focus = Math.min(focus, t.length - 1);
    dock.innerHTML = t
      .map(
        (a, i) =>
          '<div class="tile' + (zone === 'dock' && i === focus ? ' focus' : '') + (i === moving ? ' moving' : '') + '" data-i="' + i + '">' +
          '<div class="tile-bg" style="background:linear-gradient(145deg,' + esc(a.color) + ',' + shade(a.color) + ')"></div>' +
          '<div class="tile-glyph">' + glyph(a) + '</div></div>'
      )
      .join('');
    const cur = t[focus];
    $('.app-title').textContent = zone === 'dock' && cur ? cur.name : '';
    $('.dock-hint').textContent =
      moving < 0 && zone === 'dock' && cur && cur.kind !== 'add' ? 'Hold OK to move' : '';
    $('.pill').classList.toggle('focus', zone === 'pills');
    $('.glow').style.background = cur && zone === 'dock' ? 'radial-gradient(ellipse at 50% 100%, ' + cur.color + '66, transparent 65%)' : 'none';
  }

  function tick() {
    const cfg = (state.config && state.config.settings) || {};
    const d = new Date();
    const h = d.getHours();
    $('.greet').textContent = h < 5 ? 'GOOD NIGHT' : h < 12 ? 'GOOD MORNING' : h < 17 ? 'GOOD AFTERNOON' : 'GOOD EVENING';
    $('.clock').textContent = fmtTime(d.getTime() / 1000, cfg.clock24);
    $('.date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function nextWall() {
    const list = wallpapers();
    if (!list.length) return;
    wallIdx = (wallIdx + 1) % list.length;
    const back = walls[1 - wallFront];
    const img = new Image();
    img.onload = () => {
      back.style.backgroundImage = 'url("' + list[wallIdx] + '")';
      back.classList.add('on');
      walls[wallFront].classList.remove('on');
      wallFront = 1 - wallFront;
    };
    img.src = list[wallIdx];
  }

  function saveApps(list) {
    return put('/api/config', { apps: list }).catch((e) => toast('Not saved: ' + e.message));
  }

  function launch(a) {
    if (a.kind === 'add') return manageOverlay();
    if (a.kind === 'iptv') return openIPTV();
    if (a.kind === 'media') return openMedia();
    splash(a);
  }

  // Hold OK lifts the tile and it jiggles, as on the Android launcher: the arrows slide it
  // along the dock, OK or Back drops it and saves the order.
  function startMove(i) {
    if (i >= apps().length || apps().length < 2) return;
    moving = i;
    const t = dock.children[i];
    t.classList.add('moving');
    $('.move-hint').classList.add('on');
    $('.dock-hint').textContent = '';
  }

  function finishMove() {
    const t = dock.children[moving];
    if (t) t.classList.remove('moving');
    moving = -1;
    $('.move-hint').classList.remove('on');
    saveApps(apps());
    drawDock();
  }

  // moveBy swaps the lifted tile with its neighbour, and both slide from their old spots.
  function moveBy(d) {
    const list = apps().slice();
    const i = moving;
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const tiles = Array.prototype.slice.call(dock.children);
    const before = tiles.map((t) => t.offsetLeft);
    const a = tiles[i];
    const b = tiles[j];
    if (d > 0) dock.insertBefore(b, a);
    else dock.insertBefore(a, b);
    tiles.forEach((t, k) => {
      const dx = before[k] - t.offsetLeft;
      if (!dx) return;
      t.style.transition = 'none';
      t.style.left = dx + 'px';
      void t.offsetWidth;
      t.style.transition = '';
      t.style.left = '0px';
    });
    const tmp = list[i];
    list[i] = list[j];
    list[j] = tmp;
    state.config.apps = list;
    Array.prototype.forEach.call(dock.children, (t, k) => (t.dataset.i = k));
    moving = j;
    focus = j;
    $('.app-title').textContent = list[j].name;
  }

  function step(d) {
    focus = Math.max(0, Math.min(tiles().length - 1, focus + d));
    drawDock();
  }

  const screen = {
    el: root,
    idleOK: () => moving < 0,
    onShow() {
      tick();
      drawDock();
      nextWall();
      clockTimer = setInterval(tick, 10000);
      wallTimer = setInterval(nextWall, WALL_MS);
    },
    onKey(k) {
      if (moving >= 0) {
        if (k === 'left') moveBy(-1);
        else if (k === 'right') moveBy(1);
        else if (k === 'enter' || k === 'back' || k === 'hold') finishMove();
        return;
      }
      if (zone === 'pills') {
        if (k === 'down' || k === 'back') zone = 'dock';
        else if (k === 'enter') manageOverlay();
        drawDock();
        return;
      }
      if (k === 'left') step(-1);
      else if (k === 'right') step(1);
      else if (k === 'up') {
        zone = 'pills';
        drawDock();
      } else if (k === 'enter') launch(tiles()[focus]);
      else if (k === 'hold' || k === 'blue') startMove(focus);
    },
    onPoint(t) {
      if (moving >= 0) return;
      if (t.dataset.i === 'pill') zone = 'pills';
      else {
        zone = 'dock';
        focus = +t.dataset.i;
      }
      drawDock();
    },
    onClick(t) {
      if (moving >= 0) return;
      if (t.dataset.i === 'pill') return manageOverlay();
      launch(tiles()[+t.dataset.i]);
    },
  };
  onConfig(() => {
    if (moving < 0) drawDock();
    tick();
  });
  return screen;
}

// splash is the waiting screen while the browser leaves for a web app.
function splash(a) {
  const s = el('div', 'splash');
  s.innerHTML =
    '<div class="splash-tile" style="background:linear-gradient(145deg,' + esc(a.color) + ',' + shade(a.color) + ')">' +
    (a.icon ? '<img src="' + esc(a.icon) + '" alt="">' : '<span class="mono">' + esc(a.name.charAt(0)) + '</span>') +
    '</div><div class="splash-name">' + esc(a.name) + '</div><div class="spinner"></div>';
  const screen = { el: s, idleOK: () => false, onKey: (k) => k === 'back' && pop(screen) };
  push(screen);
  // Coming back with the browser's Back restores this page from cache, splash and all.
  window.addEventListener('pageshow', function again() {
    window.removeEventListener('pageshow', again);
    pop(screen);
  });
  setTimeout(() => {
    location.href = a.url;
  }, 350);
}

// pasteScreen offers what to do with text sent from the phone.
export function showPaste(p) {
  const text = p.text;
  const items = [];
  if (isURL(text)) {
    items.push({ label: 'Open', run: () => splash({ name: nameFromURL(text), url: text, color: '#3e63dd' }) });
    items.push({
      label: 'Add to home',
      run: () => {
        const apps = (state.config.apps || []).slice();
        apps.splice(Math.max(0, apps.length - 1), 0, { name: nameFromURL(text), url: text, kind: 'web' });
        put('/api/config', { apps }).then(() => toast('Added ' + nameFromURL(text)), (e) => toast(e.message));
      },
    });
  }
  items.push({ label: 'Dismiss' });
  menu('From your phone', items, { text: text.length > 400 ? text.slice(0, 400) + '…' : text });
}

function shade(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#222';
  const n = parseInt(m[1], 16);
  const f = (v) => Math.round(v * 0.45);
  return 'rgb(' + f(n >> 16) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
}
