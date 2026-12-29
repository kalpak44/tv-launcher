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
  let master = '';

  const nativeOK = () => !!video.canPlayType('application/vnd.apple.mpegurl');

  async function start() {
    if (dead) return;
    if (!master) master = await fetchText(url);
    if (dead) return;
    if (!native) native = !Hls.isSupported() || (needsNative(master) && nativeOK());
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
    // audio lists the tracks a viewer can pick: renditions the playlist declares (hls.js),
    // or those the TV's own player exposes. Flussonic's muxed tracks are counted by
    // flussonicAudio instead, since picking one means asking the server for another URL.
    audio() {
      if (hls && hls.audioTracks && hls.audioTracks.length > 1) {
        return hls.audioTracks.map((t, i) => ({ label: t.name || t.lang || 'Audio ' + (i + 1), on: i === hls.audioTrack }));
      }
      const at = video.audioTracks;
      if (at && at.length > 1) {
        return Array.prototype.map.call(at, (t, i) => ({ label: t.label || t.language || 'Audio ' + (i + 1), on: t.enabled }));
      }
      return [];
    },
    setAudio(i) {
      if (hls && hls.audioTracks && hls.audioTracks.length > 1) hls.audioTrack = i;
      else if (video.audioTracks) Array.prototype.forEach.call(video.audioTracks, (t, j) => (t.enabled = j === i));
    },
    flussonicAudio: () => flussonicAudio(master),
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

async function fetchText(url) {
  try {
    return await (await fetch(url)).text();
  } catch (e) {
    return '';
  }
}

// needsNative asks Media Source about each codec the master playlist declares.
function needsNative(text) {
  const m = /CODECS="([^"]+)"/.exec(text);
  if (!m || !window.MediaSource) return false;
  return m[1].split(',').some((c) => {
    c = c.trim();
    const audio = /^(mp4a|ac-3|ec-3|opus|flac)/i.test(c);
    return !MediaSource.isTypeSupported((audio ? 'audio' : 'video') + '/mp4; codecs="' + c + '"');
  });
}

// flussonicAudio counts the audio tracks in a rendition named tracks-v1a1a2/, or after the
// server has picked one, tracks-v1a2/ (which reports the original count via CODECS).
function flussonicAudio(text) {
  const m = /tracks-v\d+((?:a\d+)+)\//.exec(decodeURIComponent(text));
  if (!m) return 0;
  const named = m[1].match(/a\d+/g).length;
  const codecs = /CODECS="([^"]+)"/.exec(text);
  const declared = codecs ? codecs[1].split(',').filter((c) => /^(mp4a|ac-3|ec-3|opus)/i.test(c.trim())).length : 0;
  return Math.max(named, declared);
}

export function play(video) {
  const p = video.play();
  if (p && p.catch) p.catch(() => {});
}
