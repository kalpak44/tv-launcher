// Thin JSON helpers over the launcher's API, shared by the TV and the manage page.

async function request(method, path, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    const text = (await res.text()).trim();
    throw new Error(text || res.status + ' ' + res.statusText);
  }
  if (res.status === 204) return null;
  const ct = res.headers.get('Content-Type') || '';
  return ct.indexOf('json') >= 0 ? res.json() : res.text();
}

export const get = (path) => request('GET', path);
export const put = (path, body) => request('PUT', path, body);
export const post = (path, body) => request('POST', path, body);
export const del = (path) => request('DELETE', path);

export function isURL(s) {
  return /^https?:\/\/[^\s]+$/i.test(String(s || '').trim());
}

export function hostOf(u) {
  const m = /^https?:\/\/([^/:?#]+)/i.exec(u || '');
  return m ? m[1] : '';
}

// A readable default name for a pasted address: lampa.example.com → Lampa.
export function nameFromURL(u) {
  const host = hostOf(u).replace(/^www\./, '');
  const first = host.split('.')[0] || 'App';
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
