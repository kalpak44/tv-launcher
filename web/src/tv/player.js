// HLS playback: hls.js where Media Source is available, the TV's own player otherwise.
import Hls from 'hls.js';

const RETRIES = 3;

export function playHLS(video, url, onFail) {
  let hls = null;
  let tries = 0;
  let dead = false;

  function start() {
    if (dead) return;
    if (Hls.isSupported()) {
      hls = new Hls({ maxBufferLength: 30, backBufferLength: 30, liveSyncDurationCount: 3, enableWorker: true });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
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
    } else {
      video.src = url;
      video.onerror = () => retry('playback error');
      play(video);
    }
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

export function play(video) {
  const p = video.play();
  if (p && p.catch) p.catch(() => {});
}
