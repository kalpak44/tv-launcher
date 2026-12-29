// Media: the home-media-tv server's folders, with a video player and a photo viewer.
// Rename, rotate and trash go to the server as the Android client does.
import { get, post, esc } from '../shared/api.js';
import { state, el, push, pop, menu, ring, toast, fmtDuration, store } from './core.js';
import { icon } from './icons.js';
import { play } from './player.js';
import { qrSVG, manageURL } from './manage-overlay.js';

const COLS = 6;
const PAGE = 240;
const FILTERS = [
  { label: 'Everything', type: '', dir: 'up', icon: 'folder' },
  { label: 'Videos', type: 'video', dir: 'left', icon: 'video' },
  { label: 'Photos', type: 'image', dir: 'right', icon: 'image' },
  { label: 'Music', type: 'audio', dir: 'down', icon: 'audio' },
];
const SORTS = [
  { label: 'Name', key: 'name' },
  { label: 'Newest', key: 'date' },
  { label: 'Largest', key: 'size' },
];

const ICONS = {
  dir: '<svg viewBox="0 0 64 64"><path d="M6 16a4 4 0 0 1 4-4h15l5 6h24a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="#f5b544"/></svg>',
  video: '<svg viewBox="0 0 64 64"><rect x="6" y="12" width="52" height="40" rx="5" fill="#3e63dd"/><path d="M27 23v18l15-9z" fill="#fff"/></svg>',
  audio: '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#8e4ec6"/><path d="M27 42V20l14-3v20" fill="none" stroke="#fff" stroke-width="4"/><circle cx="23" cy="42" r="5" fill="#fff"/><circle cx="37" cy="38" r="5" fill="#fff"/></svg>',
  file: '<svg viewBox="0 0 64 64"><path d="M16 6h22l12 12v40H16z" fill="#6b7280"/></svg>',
};

const api = (p, q) => '/media/api/' + p + '?' + Object.keys(q).map((k) => k + '=' + encodeURIComponent(q[k])).join('&');
const raw = (path) => api('raw', { path });

export function openMedia() {
  const root = el('div', 'media');
  root.innerHTML = '<div class="media-head"><div class="media-path"></div><div class="media-meta"></div></div><div class="media-grid"></div><div class="media-keys">OK open · Hold OK actions · Green sort · Back up</div>';
  const $ = (s) => root.querySelector(s);
  const grid = $('.media-grid');
  let path = '/';
  let items = [];
  let total = 0;
  let focus = 0;
  let filter = 0;
  let sort = 0;
  let loading = false;
  const trail = [];
  let observer = null;

  async function load(reach) {
    if (!state.config.media.url) return setup();
    loading = true;
    try {
      const q = { path, offset: 0, limit: PAGE, sort: SORTS[sort].key };
      if (FILTERS[filter].type) q.type = FILTERS[filter].type;
      if (reach) q.reach = reach;
      const res = await get(api('list', q));
      items = res.items || [];
      total = res.total;
      focus = reach ? Math.max(0, items.findIndex((x) => x.path === reach)) : 0;
    } catch (e) {
      items = [];
      total = 0;
      grid.innerHTML = '<div class="media-msg">The media server did not answer: ' + esc(e.message) + '</div>';
      loading = false;
      return;
    }
    loading = false;
    draw(true);
  }

  async function more() {
    if (loading || items.length >= total) return;
    loading = true;
    const q = { path, offset: items.length, limit: PAGE, sort: SORTS[sort].key };
    if (FILTERS[filter].type) q.type = FILTERS[filter].type;
    try {
      const res = await get(api('list', q));
      items = items.concat(res.items || []);
    } catch (e) {
      toast(e.message);
    }
    loading = false;
    draw(true);
  }

  function setup() {
    grid.innerHTML = '<div class="media-msg"><div class="qr">' + qrSVG(manageURL()) + '</div><h2>Connect the media server</h2><p>Scan with your phone and enter the media server address.</p></div>';
  }

  function tile(it, i) {
    const thumb = it.type === 'image' ? '<img data-src="' + esc(api('thumb', { path: it.path })) + '" alt="">' : '';
    return (
      '<div class="mtile' + (i === focus ? ' focus' : '') + '" data-i="' + i + '">' +
      '<div class="mtile-art">' + (thumb || ICONS[it.type] || ICONS.file) + '</div>' +
      '<div class="mtile-name">' + esc(it.name) + '</div></div>'
    );
  }

  function draw(full) {
    $('.media-path').textContent = path === '/' ? 'Media' : path.split('/').filter(Boolean).join(' › ');
    $('.media-meta').textContent =
      (FILTERS[filter].type ? FILTERS[filter].label + ' · ' : '') + SORTS[sort].label + ' · ' + total + (total === 1 ? ' item' : ' items');
    if (!items.length) {
      grid.innerHTML = '<div class="media-msg">Nothing here.</div>';
      return;
    }
    if (full) {
      grid.innerHTML = items.map(tile).join('');
      lazy();
    } else {
      const old = grid.querySelector('.mtile.focus');
      if (old) old.classList.remove('focus');
      const cur = grid.children[focus];
      if (cur) cur.classList.add('focus');
    }
    const cur = grid.children[focus];
    if (cur) scrollIntoRow(cur);
    if (focus >= items.length - COLS * 3) more();
  }

  function scrollIntoRow(t) {
    const top = t.offsetTop - grid.offsetTop;
    const h = t.offsetHeight;
    if (top < grid.scrollTop) grid.scrollTop = top - h * 0.3;
    else if (top + h > grid.scrollTop + grid.clientHeight) grid.scrollTop = top + h * 1.3 - grid.clientHeight;
  }

  function lazy() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(
      (es) =>
        es.forEach((e) => {
          if (!e.isIntersecting) return;
          const img = e.target;
          img.src = img.getAttribute('data-src');
          observer.unobserve(img);
        }),
      { root: grid, rootMargin: '400px' }
    );
    grid.querySelectorAll('img[data-src]').forEach((img) => observer.observe(img));
  }

  function open(it) {
    if (!it) return;
    if (it.dir) {
      trail.push({ path, focus: it.path });
      path = it.path;
      load();
    } else if (it.type === 'video' || it.type === 'audio') {
      openPlayer(it, items.filter((x) => x.type === it.type));
    } else if (it.type === 'image') {
      openPhotos(items.filter((x) => x.type === 'image'), it, () => load(it.path));
    } else toast('This file cannot be shown on the TV');
  }

  function up() {
    const t = trail.pop();
    if (!t) return pop(screen);
    path = t.path;
    load(t.focus);
  }

  // The ring the Android client opens on hold OK: filter, rename, info, delete.
  function actions(it) {
    const opts = [{ dir: 'up', icon: icon('filter'), label: 'Show', run: filterRing }];
    if (it) {
      opts.push({ dir: 'left', icon: icon('edit'), label: 'Rename', run: () => rename(it, () => load(dirOf(it.path) + '/' + it.name)) });
      opts.push({ dir: 'right', icon: icon('info'), label: 'Info', run: () => info(it) });
      opts.push({ dir: 'down', icon: icon('delete'), label: 'Delete', danger: true, run: () => trash(it, () => load()) });
    }
    ring(opts);
  }

  // A second ring: which kind of file the folder shows. It opens on the choice in force.
  function filterRing() {
    ring(
      FILTERS.map((f, i) => ({ dir: f.dir, icon: icon(f.icon), label: f.label, run: () => { filter = i; load(); } })),
      { hint: 'Show', focus: FILTERS[filter].dir }
    );
  }

  function cycleSort() {
    sort = (sort + 1) % SORTS.length;
    toast('Sorted by ' + SORTS[sort].label.toLowerCase());
    load(items[focus] && items[focus].path);
  }

  const screen = {
    el: root,
    idleOK: () => true,
    onShow: () => load(),
    reload: () => load(items[focus] && items[focus].path),
    onKey(k) {
      const n = items.length;
      if (k === 'back') return up();
      if (!n) {
        if (k === 'hold') actions(null);
        else if (k === 'green') cycleSort();
        return;
      }
      if (k === 'left' && focus % COLS) focus--;
      else if (k === 'right' && focus < n - 1 && (focus + 1) % COLS) focus++;
      else if (k === 'up' && focus >= COLS) focus -= COLS;
      else if (k === 'down') focus = Math.min(n - 1, focus + COLS);
      else if (k === 'pageup') focus = Math.max(0, focus - COLS * 3);
      else if (k === 'pagedown') focus = Math.min(n - 1, focus + COLS * 3);
      else if (k === 'enter') return open(items[focus]);
      else if (k === 'hold' || k === 'blue') return actions(items[focus]);
      else if (k === 'green') return cycleSort();
      draw(false);
    },
    onPoint(t) {
      focus = +t.dataset.i;
      draw(false);
    },
    onClick(t) {
      focus = +t.dataset.i;
      open(items[focus]);
    },
  };
  current = screen;
  push(screen);
}

let current = null;
export function mediaConfigChanged() {
  if (current && current.el.parentNode) current.reload();
}

function dirOf(p) {
  return p.slice(0, p.lastIndexOf('/'));
}

function info(it) {
  const rows = [it.name, it.dir ? 'Folder' : sizeOf(it.size) + ' · ' + it.type, 'Modified ' + new Date(it.modified).toLocaleString()];
  menu('Info', [{ label: 'Close' }], { text: rows.join('\n') });
}

function sizeOf(b) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) {
    b /= 1024;
    i++;
  }
  return (i ? b.toFixed(1) : b) + ' ' + u[i];
}

// rename opens the TV's on-screen keyboard over a text field.
function rename(it, done) {
  const root = el('div', 'overlay');
  root.innerHTML = '<div class="menu glass rename"><div class="menu-title">Rename</div><input type="text" spellcheck="false"><div class="menu-text">OK saves · Back cancels</div></div>';
  const input = root.querySelector('input');
  input.value = it.name;
  const screen = {
    el: root,
    idleOK: () => false,
    onShow() {
      input.focus();
      const dot = it.dir ? -1 : it.name.lastIndexOf('.');
      try {
        input.setSelectionRange(0, dot > 0 ? dot : it.name.length);
      } catch (e) {}
    },
    onSubmit() {
      const name = input.value.trim();
      if (!name || name === it.name) return pop(screen);
      post(api('rename', { path: it.path, name }))
        .then(() => {
          pop(screen);
          toast('Renamed');
          it.name = name;
          done();
        })
        .catch((e) => toast(/409/.test(e.message) || /taken|exists/i.test(e.message) ? 'That name is taken' : 'Not renamed: ' + e.message));
    },
    onKey(k) {
      if (k === 'back') pop(screen);
      else if (k === 'enter') screen.onSubmit();
      else if (k === 'up' || k === 'down') input.focus();
    },
  };
  push(screen);
}

// trash moves a file to the server's trash; the ring has already asked for OK twice.
function trash(it, done) {
  post(api('trash', { path: it.path })).then(
    () => {
      toast('Moved to trash');
      done();
    },
    (e) => toast('Not deleted: ' + e.message)
  );
}

// ---------------------------------------------------------------- player

function openPlayer(it, list) {
  const root = el('div', 'mplayer');
  root.innerHTML =
    '<video playsinline></video>' +
    '<div class="osd"><div class="osd-title"></div><div class="osd-bar"><i></i></div><div class="osd-time"></div></div>' +
    '<div class="upnext glass hidden"></div>';
  const video = root.querySelector('video');
  const osd = root.querySelector('.osd');
  let osdTimer = null;
  let saveTimer = null;
  let seekStep = 0;
  let lastSeek = 0;
  let nextTimer = null;
  let cur = it;

  const key = (p) => 'resume:' + p;

  function load(item) {
    cur = item;
    root.querySelector('.osd-title').textContent = item.name;
    video.src = raw(item.path);
    const pos = store(key(item.path));
    video.onloadedmetadata = () => {
      if (pos && pos > 30 && pos < video.duration - 60) {
        video.currentTime = pos;
        toast('Resumed at ' + fmtDuration(pos));
      }
    };
    video.onerror = () => toast('The TV cannot play this file. Its codec or container is not supported by the browser.');
    video.onended = () => {
      store(key(item.path), 0);
      upNext();
    };
    play(video);
    showOSD();
  }

  function next() {
    const i = list.findIndex((x) => x.path === cur.path);
    return list[i + 1];
  }

  function upNext() {
    const n = next();
    if (!n) return pop(screen);
    const box = root.querySelector('.upnext');
    let left = 8;
    box.classList.remove('hidden');
    const draw = () => (box.innerHTML = '<div class="info-label">Up next in ' + left + '</div><div class="info-title">' + esc(n.name) + '</div><div class="menu-text">OK play now · Back stop</div>');
    draw();
    nextTimer = setInterval(() => {
      if (--left <= 0) playNext();
      else draw();
    }, 1000);
  }

  function playNext() {
    clearInterval(nextTimer);
    nextTimer = null;
    root.querySelector('.upnext').classList.add('hidden');
    const n = next();
    if (n) load(n);
  }

  function showOSD() {
    const d = video.duration || 0;
    root.querySelector('.osd-bar i').style.width = d ? (video.currentTime / d) * 100 + '%' : '0';
    root.querySelector('.osd-time').textContent = fmtDuration(video.currentTime) + ' / ' + fmtDuration(d) + (video.paused ? '   ❚❚' : '');
    osd.classList.add('on');
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => !video.paused && osd.classList.remove('on'), 4000);
  }

  // Held Left/Right speed up: 10 s, then 30 s, then 60 s, as on the Android client.
  function seek(dir) {
    const now = Date.now();
    seekStep = now - lastSeek < 400 ? seekStep + 1 : 0;
    lastSeek = now;
    const s = seekStep < 5 ? 10 : seekStep < 12 ? 30 : 60;
    video.currentTime = Math.max(0, Math.min((video.duration || 0) - 1, video.currentTime + dir * s));
    showOSD();
  }

  function actions() {
    const opts = [{ dir: 'left', icon: icon('restart'), label: 'Start over', run: () => { video.currentTime = 0; play(video); } }];
    if (next()) opts.push({ dir: 'right', icon: icon('next'), label: 'Next video', run: playNext });
    if (trackItems().length) opts.push({ dir: 'up', icon: icon('tracks'), label: 'Audio &\nsubtitles', run: () => menu('Audio & subtitles', trackItems()) });
    ring(opts);
  }

  // The tracks the browser exposes; many TVs list only the default ones for MKV.
  function trackItems() {
    const items = [];
    const at = video.audioTracks;
    if (at && at.length > 1) {
      Array.prototype.forEach.call(at, (t, i) =>
        items.push({
          label: 'Audio: ' + (t.label || t.language || 'Track ' + (i + 1)) + (t.enabled ? ' ✓' : ''),
          run: () => Array.prototype.forEach.call(at, (x, j) => (x.enabled = j === i)),
        })
      );
    }
    const tt = video.textTracks;
    if (tt && tt.length) {
      items.push({ label: 'Subtitles: off', run: () => Array.prototype.forEach.call(tt, (x) => (x.mode = 'disabled')) });
      Array.prototype.forEach.call(tt, (t, i) =>
        items.push({
          label: 'Subtitles: ' + (t.label || t.language || 'Track ' + (i + 1)) + (t.mode === 'showing' ? ' ✓' : ''),
          run: () => Array.prototype.forEach.call(tt, (x, j) => (x.mode = j === i ? 'showing' : 'disabled')),
        })
      );
    }
    return items;
  }

  const screen = {
    el: root,
    idleOK: () => video.paused,
    onShow() {
      load(it);
      saveTimer = setInterval(() => {
        if (!video.paused && video.currentTime > 0) store(key(cur.path), Math.floor(video.currentTime));
      }, 10000);
    },
    onHide() {
      if (video.currentTime > 0 && !video.ended) store(key(cur.path), Math.floor(video.currentTime));
      clearInterval(saveTimer);
      clearInterval(nextTimer);
      video.removeAttribute('src');
      video.load();
    },
    onKey(k) {
      if (nextTimer) {
        if (k === 'enter') playNext();
        else if (k === 'back') pop(screen);
        return;
      }
      if (k === 'back') return pop(screen);
      if (k === 'enter' || k === 'play' || k === 'pause') {
        if (video.paused) play(video);
        else video.pause();
        showOSD();
      } else if (k === 'left' || k === 'rw') seek(-1);
      else if (k === 'right' || k === 'ff') seek(1);
      else if (k === 'up' || k === 'hold') actions();
      else if (k === 'down') showOSD();
      else if (k === 'stop') pop(screen);
    },
  };
  push(screen);
}

// ---------------------------------------------------------------- photos

function openPhotos(list, start, onClose) {
  const root = el('div', 'photos');
  root.innerHTML = '<div class="spinner"></div><img class="photo" alt=""><div class="photo-name"></div>';
  const img = root.querySelector('.photo');
  let i = Math.max(0, list.findIndex((x) => x.path === start.path));
  let bust = '';
  let changed = false;

  async function show() {
    const it = list[i];
    if (!it) return pop(screen);
    root.querySelector('.photo-name').textContent = it.name + '   ' + (i + 1) + ' / ' + list.length;
    const src = raw(it.path) + bust;
    img.style.transform = '';
    img.className = 'photo';
    // A phone photo takes a moment to decode; the spinner shows until it does.
    root.classList.add('loading');
    img.onload = img.onerror = () => root.classList.remove('loading');
    img.src = src;
    // Chrome 68 ignores EXIF orientation, so the turn is read from the file and applied here.
    const o = await orientation(src);
    if (list[i] !== it) return;
    img.style.transform = ORIENT[o] || '';
    // A quarter turn swaps width and height, so the limits swap too.
    if (o >= 5) img.className = 'photo turned';
  }

  function rotate(dir) {
    const it = list[i];
    post(api('rotate', { path: it.path, dir })).then(
      () => {
        bust = '&v=' + Date.now();
        changed = true;
        show();
      },
      (e) => toast('Not rotated: ' + e.message)
    );
  }

  const screen = {
    el: root,
    idleOK: () => false,
    onShow: show,
    onHide: () => changed && onClose(),
    onKey(k) {
      if (k === 'back') return pop(screen);
      if (k === 'left' && i > 0) {
        i--;
        show();
      } else if (k === 'right' && i < list.length - 1) {
        i++;
        show();
      } else if (k === 'hold' || k === 'enter' || k === 'blue') {
        ring([
          { dir: 'up', icon: icon('info'), label: 'Info', run: () => info(list[i]) },
          { dir: 'left', icon: icon('rotateLeft'), label: 'Rotate left', run: () => rotate('ccw') },
          { dir: 'right', icon: icon('rotateRight'), label: 'Rotate right', run: () => rotate('cw') },
          {
            dir: 'down',
            icon: icon('delete'),
            label: 'Delete',
            danger: true,
            run: () =>
              trash(list[i], () => {
                list.splice(i, 1);
                changed = true;
                i = Math.min(i, list.length - 1);
                show();
              }),
          },
        ]);
      }
    },
  };
  push(screen);
}

const ORIENT = {
  2: 'scaleX(-1)',
  3: 'rotate(180deg)',
  4: 'scaleY(-1)',
  5: 'rotate(90deg) scaleX(-1)',
  6: 'rotate(90deg)',
  7: 'rotate(270deg) scaleX(-1)',
  8: 'rotate(270deg)',
};

// orientation reads the EXIF orientation tag from the first 64 KB of a JPEG.
async function orientation(src) {
  try {
    const res = await fetch(src, { headers: { Range: 'bytes=0-65535' } });
    const v = new DataView(await res.arrayBuffer());
    if (v.getUint16(0) !== 0xffd8) return 1;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
        const t = off + 10;
        const le = v.getUint16(t) === 0x4949;
        const ifd = t + v.getUint32(t + 4, le);
        const n = v.getUint16(ifd, le);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
        }
        return 1;
      }
      if ((marker & 0xff00) !== 0xff00) return 1;
      off += 2 + len;
    }
  } catch (e) {}
  return 1;
}
