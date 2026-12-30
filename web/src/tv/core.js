// Screen stack, remote keys and the shared state every screen reads.
import { esc } from '../shared/api.js';

// Arrow keys, OK and LG's remote codes, plus desktop equivalents for testing.
const KEYS = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  13: 'enter',
  27: 'back',
  461: 'back',
  33: 'pageup',
  34: 'pagedown',
  415: 'play',
  19: 'pause',
  413: 'stop',
  417: 'ff',
  412: 'rw',
  403: 'red',
  404: 'green',
  405: 'yellow',
  406: 'blue',
  457: 'info',
};

// Holding OK opens a screen's action menu, as on the Android launcher.
const HOLD_MS = 600;

export const state = { config: null, iptv: null };

const stack = [];
const listeners = { config: [] };

export function onConfig(fn) {
  listeners.config.push(fn);
}

export function setConfig(cfg) {
  state.config = cfg;
  listeners.config.forEach((fn) => fn(cfg));
}

export function top() {
  return stack[stack.length - 1];
}

// A screen is { el, onKey(k, e), onShow(), onHide(), idleOK() }.
export function push(screen) {
  const prev = top();
  if (prev && prev.onCover) prev.onCover();
  stack.push(screen);
  document.getElementById('app').appendChild(screen.el);
  if (screen.onShow) screen.onShow();
}

export function pop(screen) {
  const i = stack.lastIndexOf(screen || top());
  if (i <= 0) return;
  const [s] = stack.splice(i, 1);
  if (s.onHide) s.onHide();
  if (s.el.parentNode) s.el.parentNode.removeChild(s.el);
  const t = top();
  if (t && t.onUncover) t.onUncover();
}

export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

let lastInput = Date.now();
export function idleFor() {
  return Date.now() - lastInput;
}
export function touch() {
  lastInput = Date.now();
}

function typing() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}

let holdTimer = null;
let held = false;

function dispatch(k, e) {
  const s = top();
  if (s && s.onKey) s.onKey(k, e);
}

document.addEventListener('keydown', (e) => {
  touch();
  let k = KEYS[e.keyCode];
  if (e.keyCode === 8 && !typing()) k = 'back';
  if (!k) return;
  if (typing()) {
    if (k !== 'back' && k !== 'up' && k !== 'down' && !(k === 'enter' && top().onSubmit)) return;
    if (k === 'enter') {
      e.preventDefault();
      top().onSubmit();
      return;
    }
    document.activeElement.blur();
  }
  e.preventDefault();
  if (k === 'enter') {
    // OK fires on release, so holding it can mean something else.
    if (e.repeat || holdTimer || held) return;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      held = true;
      dispatch('hold', e);
    }, HOLD_MS);
    return;
  }
  dispatch(k, e);
});

document.addEventListener('keyup', (e) => {
  if (KEYS[e.keyCode] !== 'enter') return;
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
    dispatch('enter', e);
  }
  held = false;
});

// The remote's Back is the browser's Back on webOS and inside Media Station X, and on the
// first page that closes the app. One extra history entry is kept so Back lands on this
// page instead; it then goes to the top screen as an in-app back, and home ignores it.
let lastBackKey = 0;
document.addEventListener('keydown', (e) => {
  if (e.keyCode === 461 || e.keyCode === 27) lastBackKey = Date.now();
}, true);
try {
  history.replaceState({ tvl: 'root' }, '');
  history.pushState({ tvl: 'guard' }, '');
  window.addEventListener('popstate', () => {
    history.pushState({ tvl: 'guard' }, '');
    // The same press often arrives as a key too; act on it once.
    if (Date.now() - lastBackKey < 400) return;
    touch();
    dispatch('back');
  });
} catch (e) {}

// LG's Magic Remote is a pointer: hovering focuses, clicking activates.
document.addEventListener('mousemove', (e) => {
  if (!e.movementX && !e.movementY) return;
  touch();
  const s = top();
  const t = e.target.closest && e.target.closest('[data-i]');
  if (s && s.onPoint && t && s.el.contains(t)) s.onPoint(t);
});
document.addEventListener('click', (e) => {
  touch();
  const s = top();
  const t = e.target.closest && e.target.closest('[data-i]');
  if (s && s.onClick && t && s.el.contains(t)) s.onClick(t, e);
});
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  dispatch('hold', e);
});
// The Magic Remote's wheel steps one row per notch, not one per scroll event.
let lastWheel = 0;
document.addEventListener('wheel', (e) => {
  touch();
  if (Date.now() - lastWheel < 150) return;
  lastWheel = Date.now();
  dispatch(e.deltaY > 0 ? 'down' : 'up', e);
});

// ---------------------------------------------------------------- menu

// menu shows a vertical list of actions; it is the TV's ring of hold-OK actions.
export function menu(title, items, opts) {
  opts = opts || {};
  const root = el('div', 'overlay menu-overlay');
  const box = el('div', 'menu glass');
  root.appendChild(box);
  let i = opts.focus || 0;
  const screen = {
    el: root,
    idleOK: () => true,
    onKey(k) {
      if (k === 'up') i = (i + items.length - 1) % items.length;
      else if (k === 'down') i = (i + 1) % items.length;
      else if (k === 'enter') return choose(i);
      else if (k === 'back') {
        pop(screen);
        if (opts.onCancel) opts.onCancel();
        return;
      }
      draw();
    },
    onPoint(t) {
      i = +t.dataset.i;
      draw();
    },
    onClick(t) {
      choose(+t.dataset.i);
    },
  };
  function choose(n) {
    const it = items[n];
    if (it.keep) {
      it.run(redraw);
      return;
    }
    pop(screen);
    if (it.run) it.run();
  }
  function redraw(newItems) {
    if (newItems) items = newItems;
    i = Math.min(i, items.length - 1);
    draw();
  }
  function draw() {
    box.innerHTML =
      (title ? '<div class="menu-title">' + esc(title) + '</div>' : '') +
      (opts.text ? '<div class="menu-text">' + esc(opts.text) + '</div>' : '') +
      items
        .map(
          (it, n) =>
            '<div class="menu-item' + (n === i ? ' focus' : '') + (it.danger ? ' danger' : '') + '" data-i="' + n + '">' +
            esc(it.label) +
            '</div>'
        )
        .join('');
  }
  draw();
  push(screen);
  return screen;
}

// ---------------------------------------------------------------- ring

const DIRS = ['up', 'left', 'right', 'down'];

// ring is the hold-OK menu: up to four actions around a hub, one per arrow. The arrow
// picks the action on that side, OK runs it, Back closes. A `danger` action asks for OK
// a second time, so one slip of the remote never deletes anything.
// options: [{ dir, icon, label, danger, run }]; opts: { hint, confirm, focus }.
export function ring(options, opts) {
  opts = opts || {};
  const hint = opts.hint || 'Choose with\nthe arrows';
  const confirmText = opts.confirm || 'OK again\nto delete';
  const root = el('div', 'overlay ring-overlay');
  root.innerHTML =
    '<div class="ring">' +
    options
      .map((o) => '<div class="ring-opt ring-' + o.dir + (o.danger ? ' danger' : '') + '" data-i="' + o.dir + '">' + o.icon + '</div>')
      .join('') +
    '<div class="ring-hub"></div></div>';
  const hub = root.querySelector('.ring-hub');
  let focused = options.find((o) => o.dir === opts.focus) || null;
  let confirming = false;
  let closing = false;

  function draw() {
    options.forEach((o) => root.querySelector('.ring-' + o.dir).classList.toggle('focus', o === focused));
    hub.textContent = !focused ? hint : confirming ? confirmText : focused.label;
    hub.classList.toggle('confirm', confirming);
  }

  function pick(o) {
    if (!o || o === focused) return;
    focused = o;
    confirming = false;
    draw();
  }

  function run() {
    if (!focused || closing) return;
    if (focused.danger && !confirming) {
      confirming = true;
      draw();
      hub.classList.remove('pulse');
      void hub.offsetWidth;
      hub.classList.add('pulse');
      return;
    }
    close(focused.run);
  }

  function close(then) {
    closing = true;
    root.classList.add('closing');
    setTimeout(() => {
      pop(screen);
      if (then) then();
    }, 140);
  }

  const screen = {
    el: root,
    idleOK: () => true,
    onShow() {
      draw();
      // Next frame, so the actions fly out from the hub instead of appearing in place.
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('open')));
    },
    onKey(k) {
      if (closing) return;
      if (k === 'back') return close(opts.onCancel);
      if (k === 'enter') return run();
      if (DIRS.indexOf(k) >= 0) pick(options.find((o) => o.dir === k));
    },
    onPoint(t) {
      pick(options.find((o) => o.dir === t.dataset.i));
    },
    onClick(t) {
      pick(options.find((o) => o.dir === t.dataset.i));
      run();
    },
  };
  push(screen);
  return screen;
}

// toast shows a short message over whatever is on screen.
let toastTimer = null;
export function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) {
    t = el('div', 'toast glass');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

export function fmtTime(sec, clock24) {
  const d = new Date(sec * 1000);
  let h = d.getHours();
  const m = ('0' + d.getMinutes()).slice(-2);
  if (clock24 !== false) return ('0' + h).slice(-2) + ':' + m;
  const ap = h < 12 ? 'AM' : 'PM';
  h = h % 12 || 12;
  return h + ':' + m + ' ' + ap;
}

export function fmtDuration(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = ('0' + (s % 60)).slice(-2);
  return h ? h + ':' + ('0' + m).slice(-2) + ':' + ss : m + ':' + ss;
}

export function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    return null;
  }
}
