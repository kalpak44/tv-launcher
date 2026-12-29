// Manage page, for a phone or a computer: apps, IPTV, media server, waiting screen,
// and sending text to the TV. Every change is saved at once and reaches the TV live.
import { get, put, post, esc, isURL, nameFromURL } from '../shared/api.js';

const app = document.getElementById('app');
let cfg = null;
let status = {};
let groups = [];

const BUILTIN = {
  iptv: { name: 'IPTV', kind: 'iptv' },
  media: { name: 'Media', kind: 'media' },
};

async function boot() {
  try {
    cfg = await get('/api/config');
  } catch (e) {
    app.innerHTML = '<p class="err">Cannot reach the launcher: ' + esc(e.message) + '</p>';
    return;
  }
  render();
  loadGroups();
  const es = new EventSource('/api/events');
  es.addEventListener('iptv', (e) => {
    const was = status.loading || status.guideLoading;
    status = JSON.parse(e.data);
    drawStatus();
    if (was && !status.loading) loadGroups();
  });
  es.addEventListener('config', (e) => {
    const next = JSON.parse(e.data);
    next.publicURL = cfg.publicURL;
    // Another phone or the TV changed something; redraw unless this page is mid-edit.
    const editing = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
    cfg = next;
    if (!editing) render();
  });
}

function loadGroups() {
  get('/api/iptv/channels').then((d) => {
    status = d.status;
    groups = d.groups.map((g, i) => ({ name: g, count: d.channels.filter((c) => c[3] === i).length }));
    drawGroups();
    drawStatus();
  }, () => {});
}

function render() {
  app.innerHTML =
    '<header><h1>TV Launcher</h1><p>Changes are saved right away and show on the TV.</p></header>' +
    section('send', 'Send to TV', '<textarea id="paste" rows="3" placeholder="A link, an address, any text"></textarea><button id="send" class="primary">Send</button><p class="hint">The TV offers to open a link or add it to the home screen.</p>') +
    section('apps', 'Apps on the home screen', '<div id="apps"></div><div class="row wrap"><button id="add-app">Add a web app</button><span id="add-builtin"></span></div>') +
    section(
      'iptv',
      'IPTV',
      '<label>Playlist <span id="pl-hint" class="hint"></span></label>' +
        '<textarea id="playlist" rows="3" placeholder="Paste the playlist address, or the playlist itself (#EXTM3U…)"></textarea>' +
        '<div class="row"><button id="save-playlist" class="primary">Save playlist</button><button id="clear-playlist">Remove</button><button id="reload">Reload now</button></div>' +
        '<p class="hint">Kept on the server only. It is never shown again, here or on the TV.</p>' +
        '<div id="iptv-status" class="status"></div>' +
        '<label for="epg">Guide (XMLTV address)</label><input id="epg" type="url" placeholder="https://…/epg.xml">' +
        '<label class="check"><input id="adult" type="checkbox"> Show adult categories</label>' +
        '<details><summary>Categories on the TV</summary><div id="groups" class="groups"></div></details>'
    ) +
    section(
      'media',
      'Media server',
      '<label for="media-url">Address</label><input id="media-url" type="url" placeholder="http://192.168.1.7:8090">' +
        '<label for="media-token">Token <span id="token-hint" class="hint"></span></label><input id="media-token" type="password" autocomplete="off" placeholder="Leave empty to keep it">' +
        '<div class="row"><button id="save-media" class="primary">Save</button><button id="clear-token">Remove token</button></div>'
    ) +
    section(
      'saver',
      'Waiting screen',
      '<label for="saver-min">Start after (minutes, 0 turns it off)</label><input id="saver-min" type="number" min="0" max="240">' +
        '<label class="check"><input id="clock24" type="checkbox"> 24-hour clock</label>' +
        '<label for="walls">Your own photos (one address per line; empty uses the built-in ones)</label><textarea id="walls" rows="3" placeholder="https://…/photo.jpg"></textarea>'
    ) +
    section('backup', 'Backup', '<p class="hint">Apps and settings as JSON. The playlist and the media token are not included.</p><div class="row"><button id="export">Copy settings</button><button id="import">Paste settings</button></div><textarea id="backup" rows="4" class="hidden"></textarea>');

  bind();
  drawApps();
  drawGroups();
  drawStatus();
}

function section(id, title, body) {
  return '<section id="s-' + id + '"><h2>' + title + '</h2>' + body + '</section>';
}

const $ = (s) => document.querySelector(s);

function flash(msg, bad) {
  let t = $('#flash');
  if (!t) {
    t = document.createElement('div');
    t.id = 'flash';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => (t.className = ''), 2500);
}

function save(body, msg) {
  return put('/api/config', body).then(
    (st) => {
      st.publicURL = cfg.publicURL;
      cfg = st;
      flash(msg || 'Saved');
      return st;
    },
    (e) => {
      flash(e.message, true);
      throw e;
    }
  );
}

function bind() {
  $('#send').onclick = () => {
    const text = $('#paste').value.trim();
    if (!text) return;
    post('/api/paste', { text }).then(() => {
      $('#paste').value = '';
      flash('Sent to the TV');
    }, (e) => flash(e.message, true));
  };

  $('#add-app').onclick = () => {
    const apps = cfg.apps.slice();
    apps.push({ name: 'New app', url: 'https://', kind: 'web', _new: true });
    cfg.apps = apps;
    drawApps(apps.length - 1);
  };

  $('#save-playlist').onclick = () => {
    const value = $('#playlist').value.trim();
    if (!value) return flash('Paste the playlist first', true);
    post('/api/iptv/playlist', { value }).then((st) => {
      st.publicURL = cfg.publicURL;
      cfg = st;
      $('#playlist').value = '';
      drawPlaylistHint();
      flash('Playlist saved; the TV is loading it');
    }, (e) => flash(e.message, true));
  };
  $('#clear-playlist').onclick = () => {
    if (!confirm('Remove the playlist from the server?')) return;
    post('/api/iptv/playlist', { value: '' }).then((st) => {
      st.publicURL = cfg.publicURL;
      cfg = st;
      drawPlaylistHint();
      flash('Playlist removed');
    }, (e) => flash(e.message, true));
  };
  $('#reload').onclick = () => post('/api/iptv/reload').then(() => flash('Reloading'), (e) => flash(e.message, true));

  $('#epg').value = cfg.iptv.epg || '';
  $('#epg').onchange = () => save({ iptv: { epg: $('#epg').value.trim() } }, 'Guide saved; loading it can take a minute');
  $('#adult').checked = !!cfg.settings.showAdult;
  $('#adult').onchange = () => save({ settings: Object.assign({}, cfg.settings, { showAdult: $('#adult').checked }) });
  drawPlaylistHint();

  $('#media-url').value = cfg.media.url || '';
  $('#token-hint').textContent = cfg.media.tokenSet ? '(set)' : '(none)';
  $('#save-media').onclick = () => {
    const body = { media: { url: $('#media-url').value.trim() } };
    const tok = $('#media-token').value.trim();
    if (tok) body.media.token = tok;
    save(body, 'Media server saved').then(() => render());
  };
  $('#clear-token').onclick = () => save({ media: { token: '' } }, 'Token removed').then(() => render());

  $('#saver-min').value = cfg.settings.screensaverMin;
  $('#saver-min').onchange = () => save({ settings: Object.assign({}, cfg.settings, { screensaverMin: Math.max(0, parseInt($('#saver-min').value, 10) || 0) }) });
  $('#clock24').checked = cfg.settings.clock24;
  $('#clock24').onchange = () => save({ settings: Object.assign({}, cfg.settings, { clock24: $('#clock24').checked }) });
  $('#walls').value = (cfg.settings.wallpapers || []).join('\n');
  $('#walls').onchange = () => {
    const list = $('#walls').value.split(/\s+/).filter(isURL);
    save({ settings: Object.assign({}, cfg.settings, { wallpapers: list }) });
  };

  $('#export').onclick = () => {
    const box = $('#backup');
    box.classList.remove('hidden');
    box.value = JSON.stringify({ apps: cfg.apps, settings: cfg.settings, iptv: { epg: cfg.iptv.epg, hiddenGroups: cfg.iptv.hiddenGroups, favorites: cfg.iptv.favorites }, media: { url: cfg.media.url } }, null, 2);
    box.select();
    try {
      document.execCommand('copy');
      flash('Copied');
    } catch (e) {}
  };
  $('#import').onclick = () => {
    const box = $('#backup');
    if (box.classList.contains('hidden') || !box.value.trim()) {
      box.classList.remove('hidden');
      box.value = '';
      box.placeholder = 'Paste the settings JSON here, then press Paste settings again';
      box.focus();
      return;
    }
    let body;
    try {
      body = JSON.parse(box.value);
    } catch (e) {
      return flash('That is not valid JSON', true);
    }
    save(body, 'Settings restored').then(() => render());
  };
}

function drawPlaylistHint() {
  $('#pl-hint').textContent = cfg.iptv.playlistSet ? '(saved: ' + cfg.iptv.playlistHint + ')' : '(none yet)';
}

function drawStatus() {
  const box = $('#iptv-status');
  if (!box) return;
  const s = status || {};
  const parts = [];
  if (s.loading) parts.push('Loading the playlist…');
  else if (s.error) parts.push('<span class="err">Playlist: ' + esc(s.error) + '</span>');
  else if (s.channels) parts.push(s.channels + ' channels');
  if (s.guideLoading) parts.push('loading the guide…');
  else if (s.guideError) parts.push('<span class="err">Guide: ' + esc(s.guideError) + '</span>');
  else if (s.guided) parts.push('guide for ' + s.guided);
  box.innerHTML = parts.join(' · ');
}

function drawGroups() {
  const box = $('#groups');
  if (!box) return;
  if (!groups.length) {
    box.innerHTML = '<p class="hint">They appear once a playlist is loaded.</p>';
    return;
  }
  const hidden = cfg.iptv.hiddenGroups || [];
  box.innerHTML = groups
    .map((g, i) => '<label class="check grp"><input type="checkbox" data-g="' + i + '"' + (hidden.indexOf(g.name) < 0 ? ' checked' : '') + '> ' + esc(g.name) + ' <em>' + g.count + '</em></label>')
    .join('');
  box.onchange = () => {
    const off = [];
    box.querySelectorAll('input').forEach((c) => !c.checked && off.push(groups[+c.dataset.g].name));
    save({ iptv: { hiddenGroups: off } });
  };
}

function drawApps(editing) {
  const box = $('#apps');
  const apps = cfg.apps;
  box.innerHTML = apps
    .map((a, i) => {
      const builtin = a.kind !== 'web';
      return (
        '<div class="app' + (i === editing ? ' open' : '') + '" data-i="' + i + '">' +
        '<div class="app-row">' +
        '<span class="swatch" style="background:' + esc(a.color || '#555') + '">' + (a.icon ? '<img src="' + esc(a.icon) + '" alt="">' : esc((a.name || '?').charAt(0))) + '</span>' +
        '<span class="app-name">' + esc(a.name) + '<small>' + esc(builtin ? 'built in' : a.url) + '</small></span>' +
        '<button data-act="up" title="Move left"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button data-act="down" title="Move right"' + (i === apps.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button data-act="edit">Edit</button>' +
        '<button data-act="remove" class="danger" title="Remove">✕</button>' +
        '</div>' +
        '<div class="app-edit">' +
        '<label>Name</label><input data-f="name" value="' + esc(a.name) + '">' +
        (builtin ? '' : '<label>Address</label><input data-f="url" type="url" value="' + esc(a.url) + '">') +
        '<label>Icon address (optional)</label><input data-f="icon" type="url" value="' + esc(a.icon || '') + '" placeholder="https://…/icon.svg">' +
        '<label>Colour</label><input data-f="color" type="color" value="' + esc(/^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#3e63dd') + '">' +
        '<div class="row"><button data-act="save" class="primary">Save</button><button data-act="cancel">Cancel</button></div>' +
        '</div></div>'
      );
    })
    .join('');

  box.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const row = b.closest('.app');
    const i = +row.dataset.i;
    const list = cfg.apps.slice();
    const act = b.dataset.act;
    if (act === 'edit') return drawApps(i === editing ? undefined : i);
    if (act === 'cancel') {
      cfg.apps = list.filter((a) => !a._new);
      return drawApps();
    }
    if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      const t = list[i];
      list[i] = list[j];
      list[j] = t;
    } else if (act === 'remove') {
      if (!confirm('Remove ' + list[i].name + ' from the home screen?')) return;
      list.splice(i, 1);
    } else if (act === 'save') {
      const a = Object.assign({}, list[i]);
      row.querySelectorAll('.app-edit input').forEach((inp) => (a[inp.dataset.f] = inp.value.trim()));
      if (a.kind === 'web' && !isURL(a.url)) return flash('The address must start with http:// or https://', true);
      if (a.kind === 'web' && (!a.name || a.name === 'New app')) a.name = a.name && a.name !== 'New app' ? a.name : nameFromURL(a.url);
      delete a._new;
      list[i] = a;
    }
    save({ apps: list.filter((a) => !a._new) }).then(() => drawApps(), () => {});
  };

  const add = $('#add-builtin');
  add.innerHTML = Object.keys(BUILTIN)
    .filter((k) => !apps.some((a) => a.kind === k))
    .map((k) => '<button data-k="' + k + '">Add ' + BUILTIN[k].name + '</button>')
    .join('');
  add.onclick = (e) => {
    const k = e.target.dataset.k;
    if (k) save({ apps: cfg.apps.filter((a) => !a._new).concat([Object.assign({}, BUILTIN[k])]) }).then(() => drawApps());
  };
}

boot();
