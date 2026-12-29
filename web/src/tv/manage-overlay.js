// The QR code that opens the manage page on a phone, with what the phone sent last.
import qrcode from 'qrcode-generator';
import { get, esc } from '../shared/api.js';
import { state, el, push, pop } from './core.js';
import { showPaste } from './home.js';

export function manageURL() {
  const base = (state.config && state.config.publicURL) || location.origin;
  return base.replace(/\/$/, '') + '/manage';
}

export function qrSVG(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

export function manageOverlay() {
  const root = el('div', 'overlay');
  const box = el('div', 'manage glass');
  root.appendChild(box);
  let pastes = [];
  let i = -1;

  function draw() {
    const url = manageURL();
    box.innerHTML =
      '<div class="qr">' + qrSVG(url) + '</div>' +
      '<div class="manage-text">' +
      '<h2>Manage from your phone</h2>' +
      '<p>Scan to add, edit and reorder apps, set the IPTV playlist and the media server, or send a link to this TV. It works from a computer too:</p>' +
      '<div class="manage-url">' + esc(url) + '</div>' +
      (pastes.length
        ? '<div class="paste-head">Sent from your phone</div>' +
          pastes
            .slice(0, 4)
            .map((p, n) => '<div class="paste' + (n === i ? ' focus' : '') + '" data-i="' + n + '">' + esc(p.text.slice(0, 90)) + '</div>')
            .join('')
        : '') +
      '</div>';
  }

  const screen = {
    el: root,
    idleOK: () => true,
    onShow() {
      draw();
      get('/api/pastes').then((p) => {
        pastes = p || [];
        draw();
      }, () => {});
    },
    onKey(k) {
      const n = Math.min(4, pastes.length);
      if (k === 'back') return pop(screen);
      if (k === 'down' && i < n - 1) i++;
      else if (k === 'up' && i >= 0) i--;
      else if (k === 'enter' && i >= 0) {
        pop(screen);
        return showPaste(pastes[i]);
      }
      draw();
    },
    onPoint(t) {
      i = +t.dataset.i;
      draw();
    },
    onClick(t) {
      pop(screen);
      showPaste(pastes[+t.dataset.i]);
    },
  };
  push(screen);
}
