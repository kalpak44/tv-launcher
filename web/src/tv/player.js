// HLS playback. hls.js decodes through Media Source, which on many TVs cannot take
// HEVC HDR or AC-3, while the TV's own HLS player can. Each stream therefore goes to
// hls.js only when Media Source supports its codecs, and to the native player otherwise.
import Hls from 'hls.js';
import { report } from './diag.js';

const RETRIES = 3;

export function playHLS(video, url, onFail) {
  let hls = null;
  let tries = 0;
  let dead = false;
  let native = false;

  const nativeOK = () => !!video.canPlayType('application/vnd.apple.mpegurl');

  async function start() {
    if (dead) return;
    if (!native) native = !Hls.isSupported() || ((await needsNative(url)) && nativeOK());
    if (dead) return;
    if (tries === 0) report('playback-start', { url, mode: native ? 'native' : 'hls.js' });
    if (native) startNative();
    else startHls();
  }

  function startHls() {
    hls = new Hls({ maxBufferLength: 30, backBufferLength: 30, liveSyncDurationCount: 3, enableWorker: true });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      report('playback-error', { url, mode: 'hls.js', type: data.type, details: data.details, reason: String(data.reason || (data.error && data.error.message) || '') });
      // A codec Media Source refuses will not work on a retry; the native player may.
      if (isCodecError(data) && nativeOK()) {
        stopHls();
        native = true;
        startNative();
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && tries < RETRIES) {
        tries++;
        hls.recoverMediaError();
        return;
      }
      retry(data.details || data.type);
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => play(video));
  }

  function startNative() {
    video.onerror = () => {
      const e = video.error || {};
      report('playback-error', { url, mode: 'native', code: e.code, message: e.message || '' });
      retry(e.code === 4 ? 'this TV cannot decode the stream' : 'playback error');
    };
    video.src = url;
    play(video);
  }

  function retry(why) {
    stopHls();
    if (dead) return;
    if (tries++ < RETRIES) {
      setTimeout(start, 1500 * tries);
      return;
    }
    if (onFail) onFail(why);
  }

  function stopHls() {
    if (hls) {
      hls.destroy();
      hls = null;
    }
  }

  start();
  return {
    stop() {
      dead = true;
      stopHls();
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    },
  };
}

function isCodecError(data) {
  const d = data.details;
  return (
    d === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR ||
    d === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR ||
    d === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR
  );
}

// needsNative reads the master playlist's CODECS and asks Media Source about each one.
async function needsNative(url) {
  let text;
  try {
    text = await (await fetch(url)).text();
  } catch (e) {
    return false;
  }
  const m = /CODECS="([^"]+)"/.exec(text);
  if (!m || !window.MediaSource) return false;
  return m[1].split(',').some((c) => {
    c = c.trim();
    const audio = /^(mp4a|ac-3|ec-3|opus|flac)/i.test(c);
    return !MediaSource.isTypeSupported((audio ? 'audio' : 'video') + '/mp4; codecs="' + c + '"');
  });
}

export function play(video) {
  const p = video.play();
  if (p && p.catch) p.catch(() => {});
}
