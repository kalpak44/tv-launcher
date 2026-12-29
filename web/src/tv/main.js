// TV entry point: loads the config, keeps it live over server events, and starts
// the waiting screen when the remote has been idle.
import { get } from '../shared/api.js';
import { state, push, top, setConfig, idleFor, toast } from './core.js';
import { homeScreen, showPaste } from './home.js';
import { showScreensaver, screensaverOn, hideScreensaver } from './screensaver.js';
import { iptvUpdated, iptvConfigChanged } from './iptv.js';
import { mediaConfigChanged } from './media.js';
import { reportCapabilities } from './diag.js';

async function boot() {
  let cfg;
  for (;;) {
    try {
      cfg = await get('/api/config');
      break;
    } catch (e) {
      document.getElementById('app').innerHTML = '<div class="boot">Waiting for the server…</div>';
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  document.getElementById('app').innerHTML = '';
  setConfig(cfg);
  push(homeScreen());
  listen();
  reportCapabilities();
  setInterval(checkIdle, 15000);
}

function listen() {
  const es = new EventSource('/api/events');
  es.addEventListener('config', (e) => {
    const prev = state.config;
    const next = JSON.parse(e.data);
    next.publicURL = prev.publicURL;
    setConfig(next);
    if (JSON.stringify(prev.iptv) !== JSON.stringify(next.iptv) || prev.settings.showAdult !== next.settings.showAdult) iptvConfigChanged();
    if (JSON.stringify(prev.media) !== JSON.stringify(next.media)) mediaConfigChanged();
  });
  es.addEventListener('paste', (e) => {
    hideScreensaver();
    showPaste(JSON.parse(e.data));
  });
  // Reload the channel list only once a load has finished, not on every progress step.
  let wasBusy = false;
  es.addEventListener('iptv', (e) => {
    const s = JSON.parse(e.data);
    state.iptv = s;
    const busy = s.loading || s.guideLoading;
    if (wasBusy && !busy) {
      iptvUpdated();
      if (s.error) toast('Playlist: ' + s.error);
      else if (s.guideError) toast('Guide: ' + s.guideError);
    }
    wasBusy = busy;
  });
}

function checkIdle() {
  const min = state.config.settings.screensaverMin;
  if (!min || screensaverOn()) return;
  const t = top();
  if (t && t.idleOK && t.idleOK() && idleFor() >= min * 60000) showScreensaver();
}

// The pointer wakes the waiting screen too, wherever it lands.
document.addEventListener('mousemove', (e) => {
  if ((e.movementX || e.movementY) && screensaverOn()) hideScreensaver();
});

boot();
