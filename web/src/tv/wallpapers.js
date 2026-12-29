import { state } from './core.js';

const BUILT_IN = [];
for (let i = 1; i <= 12; i++) BUILT_IN.push('/wallpapers/' + ('0' + i).slice(-2) + '.jpg');

// wallpapers returns the photos set on the manage page, or the built-in ones.
export function wallpapers() {
  const own = state.config && state.config.settings && state.config.settings.wallpapers;
  return own && own.length ? own : BUILT_IN;
}

export function shuffled() {
  const a = wallpapers().slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}
