// Light / dark theme. Dark is the default; the choice is kept per browser.
// index.html applies the saved theme before the CSS paints (no flash), this
// module switches it at runtime. The palettes themselves live in tokens.css.

import { STORAGE } from '../config.js';

const META = { dark: '#0f0f0f', light: '#f4f5f8' };

export const THEME_OPTIONS = [
  { value: 'light', icon: 'sun', label: 'Light' },
  { value: 'dark', icon: 'moon', label: 'Dark' },
];

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function setTheme(theme) {
  if (theme === currentTheme()) return;
  const apply = () => {
    if (theme === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META[theme]);
  };
  try {
    localStorage.setItem(STORAGE.theme, theme);
  } catch {
    /* private mode: the theme just won't stick */
  }
  // A short cross-fade instead of every colour snapping at once.
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A hidden page never paints, so a view transition would just wait: switch directly.
  if (document.startViewTransition && !calm && document.visibilityState === 'visible') {
    const transition = document.startViewTransition(apply);
    // A skipped transition still applies the theme; just don't report it as an error.
    for (const step of [transition.ready, transition.updateCallbackDone, transition.finished]) step.catch(() => {});
  } else apply();
}
