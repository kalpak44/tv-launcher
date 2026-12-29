// Reports what this browser can decode, and why a stream failed, to /api/diag, so a
// playback problem on the TV can be read from the server instead of guessed at.
const CODECS = {
  avc: 'avc1.4d401e',
  hevcMain: 'hvc1.1.6.L120.90',
  hevcMain10: 'hvc1.2.2.L150.90',
  hev1Main10: 'hev1.2.4.L150.90',
  aac: 'mp4a.40.2',
  ac3: 'ac-3',
  eac3: 'ec-3',
};

export function report(kind, data) {
  try {
    fetch('/api/diag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ kind }, data)),
    }).catch(() => {});
  } catch (e) {}
}

export function reportCapabilities() {
  const v = document.createElement('video');
  const mse = {};
  const native = {};
  Object.keys(CODECS).forEach((k) => {
    const c = CODECS[k];
    const type = /^(mp4a|ac-3|ec-3)/.test(c) ? 'audio' : 'video';
    mse[k] = !!(window.MediaSource && MediaSource.isTypeSupported(type + '/mp4; codecs="' + c + '"'));
    native[k] = v.canPlayType(type + '/mp4; codecs="' + c + '"');
  });
  native.hls = v.canPlayType('application/vnd.apple.mpegurl');
  native.ts = v.canPlayType('video/mp2t');
  native.ac3file = v.canPlayType('audio/ac3');
  report('capabilities', { mse, native, screen: screen.width + 'x' + screen.height, dpr: window.devicePixelRatio });
}
