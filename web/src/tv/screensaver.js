// The waiting screen: photos panning and crossfading, with a clock that changes
// corner on every photo so nothing stays lit in one place.
import { state, el, push, pop, fmtTime } from './core.js';
import { shuffled } from './wallpapers.js';

const PHOTO_MS = 40000;

let active = null;

export function screensaverOn() {
  return !!active;
}

export function showScreensaver() {
  if (active) return;
  const root = el('div', 'saver');
  root.innerHTML = '<div class="saver-photo"></div><div class="saver-photo"></div><div class="saver-shade"></div><div class="saver-clock"><div class="saver-time"></div><div class="saver-date"></div></div>';
  const layers = root.querySelectorAll('.saver-photo');
  const clockBox = root.querySelector('.saver-clock');
  let order = shuffled();
  let n = 0;
  let front = 0;
  let left = Math.random() < 0.5;
  let photoTimer = null;
  let clockTimer = null;

  function tick() {
    const d = new Date();
    root.querySelector('.saver-time').textContent = fmtTime(d.getTime() / 1000, state.config.settings.clock24);
    root.querySelector('.saver-date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function next() {
    if (n >= order.length) {
      order = shuffled();
      n = 0;
    }
    const src = order[n++];
    const img = new Image();
    img.onload = () => {
      const back = layers[1 - front];
      back.style.backgroundImage = 'url("' + src + '")';
      // Restart the pan from a random direction so consecutive photos differ.
      back.className = 'saver-photo pan' + (1 + Math.floor(Math.random() * 4));
      void back.offsetWidth;
      back.classList.add('on');
      layers[front].classList.remove('on');
      front = 1 - front;
      left = !left;
      clockBox.className = 'saver-clock ' + (left ? 'left' : 'right');
    };
    img.src = src;
  }

  const screen = {
    el: root,
    idleOK: () => false,
    onShow() {
      tick();
      next();
      photoTimer = setInterval(next, PHOTO_MS);
      clockTimer = setInterval(tick, 10000);
    },
    onHide() {
      clearInterval(photoTimer);
      clearInterval(clockTimer);
      active = null;
    },
    // Any key only wakes the screen; it does not also act on what is behind.
    onKey: () => pop(screen),
    onPoint: () => pop(screen),
    onClick: () => pop(screen),
  };
  active = screen;
  push(screen);
}

export function hideScreensaver() {
  if (active) pop(active);
}
