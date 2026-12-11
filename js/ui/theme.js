// Thème de l'interface : 'system' (suit Windows), 'light' ou 'dark'.
// Le choix est mémorisé ; un script dans index.html l'applique avant l'affichage pour éviter un flash.

const KEY = 'tm.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function getThemeMode() {
  const m = localStorage.getItem(KEY);
  return m === 'light' || m === 'dark' ? m : 'system';
}

/** Thème réellement affiché : 'light' ou 'dark'. */
export function resolvedTheme() {
  const m = getThemeMode();
  return m === 'system' ? (media.matches ? 'dark' : 'light') : m;
}

export function setThemeMode(mode) {
  localStorage.setItem(KEY, mode);
  apply();
}

function apply() {
  const t = resolvedTheme();
  document.documentElement.dataset.theme = t;
  document.dispatchEvent(new CustomEvent('fm:theme', { detail: { theme: t, mode: getThemeMode() } }));
}

media.addEventListener('change', () => { if (getThemeMode() === 'system') apply(); });

/** Lit une variable CSS du thème courant (ex. cssVar('--text')). */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

apply();
