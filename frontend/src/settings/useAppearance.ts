import { useEffect, useState } from 'react';
export type Theme = 'dark' | 'light' | 'system' | 'cats';
export const DEFAULT_APPEARANCE = { theme: 'light' as Theme, accent: '#4b596e' };
export const CAT_ACCENT = '#e8799a';
const THEMES: readonly Theme[] = ['dark', 'light', 'system', 'cats'];
export function readAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem('studio.appearance.v1') ?? 'null');
    return {
      theme: THEMES.includes(saved?.theme) ? saved.theme as Theme : DEFAULT_APPEARANCE.theme,
      accent: /^#[0-9a-f]{6}$/i.test(saved?.accent ?? '') ? saved.accent as string : DEFAULT_APPEARANCE.accent,
    };
  } catch { return DEFAULT_APPEARANCE; }
}
export function useAppearance() {
  const [appearance, setAppearance] = useState(readAppearance);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const cats = appearance.theme === 'cats';
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const changed = () => setSystemDark(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    try { localStorage.setItem('studio.appearance.v1', JSON.stringify(appearance)); } catch { /* Storage may be disabled. */ }
  }, [appearance]);
  useEffect(() => {
    // Lets the page itself (overscroll area, native controls) match the theme.
    if (cats) document.documentElement.dataset.appearance = 'cats';
    else delete document.documentElement.dataset.appearance;
  }, [cats]);
  return { ...appearance, cats, light: cats || appearance.theme === 'light' || (appearance.theme === 'system' && !systemDark),
    setTheme: (theme: Theme) => setAppearance(value => ({ ...value, theme })),
    setAccent: (accent: string) => setAppearance(value => ({ ...value, accent })),
  };
}
