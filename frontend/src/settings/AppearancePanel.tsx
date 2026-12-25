import { useState } from 'react';
import type { Theme } from './useAppearance';
import { CAT_ACCENT, DEFAULT_APPEARANCE } from './useAppearance';
import { CatFace, CatMascot } from '../cats/CatMascot';
import styles from '../App.module.css';
const colors = [['#4b596e', 'Graphite'], ['#e8799a', 'Strawberry Milk'], ['#5267df', 'Studio Blue'], ['#8b5cf6', 'Electric Violet'], ['#06b6d4', 'Neon Cyan'], ['#10b981', 'Emerald Mint'],
  ['#f59e0b', 'Amber Gold'], ['#f43f5e', 'Crimson Coral'], ['#64748b', 'Monochrome']];
const themes: { value: Theme; label: string }[] = [
  { value: 'dark', label: 'Тёмная' },
  { value: 'light', label: 'Светлая' },
  { value: 'system', label: 'Системная' },
  { value: 'cats', label: 'Котики' },
];
export function AppearancePanel({ theme, accent, setTheme, setAccent, onReplayTour, onClose }: {
  theme: Theme; accent: string; setTheme: (theme: Theme) => void; setAccent: (color: string) => void;
  onReplayTour: () => void; onClose: () => void;
}) {
  const [custom, setCustom] = useState(accent);
  const [error, setError] = useState('');
  const cats = theme === 'cats';
  function chooseTheme(value: Theme) {
    // The cat skin has its own strawberry accent; keep classic modes neutral
    // when the user has not picked a custom colour.
    let nextAccent = accent;
    if (value === 'cats' && accent === DEFAULT_APPEARANCE.accent) nextAccent = CAT_ACCENT;
    if (value !== 'cats' && accent === CAT_ACCENT) nextAccent = DEFAULT_APPEARANCE.accent;
    if (nextAccent !== accent) {
      setAccent(nextAccent);
      setCustom(nextAccent);
    }
    setTheme(value);
  }
  return <section className={styles.settings} aria-labelledby="settings-title">
    <h1 id="settings-title">{cats && <CatFace size={24} />}Персонализация</h1><p>Настройка темы и акцентного цвета рабочего пространства</p>
    {cats && (
      <div className={styles.catHint}>
        <CatMascot size={78} className={styles.catHintMascot} />
        <p><strong>Мяу!</strong> Включён стиль «Милые котики»: молочная палитра, лапки и мягкие тени. Акцентный цвет можно оставить свой.</p>
      </div>
    )}
    <fieldset><legend>Режим интерфейса</legend><div className={styles.choices}>
      {themes.map(({ value, label }) => <button key={value} type="button" className={styles.themeOption} aria-pressed={theme === value}
        onClick={() => chooseTheme(value)}>{value === 'cats' && <CatFace size={18} />}{label}</button>)}
    </div></fieldset>
    <fieldset><legend>Цвет темы</legend><div className={styles.choices}>
      {colors.map(([color, name]) => <button key={color} type="button" aria-pressed={accent === color} onClick={() => { setAccent(color); setCustom(color); }}>
        <span style={{ color }}>●</span> {name}</button>)}
    </div></fieldset>
    <form onSubmit={event => {
      event.preventDefault();
      if (!/^#[0-9a-f]{6}$/i.test(custom)) { setError('Введите цвет в формате #8b5cf6'); return; }
      setAccent(custom); setError('');
    }}>
      <label htmlFor="accent-color">Свой цвет · HEX</label>
      <div className={styles.choices}>
        <input aria-label="Выбрать цвет" type="color" value={/^#[0-9a-f]{6}$/i.test(custom) ? custom : accent} onChange={event => setCustom(event.target.value)} />
        <input id="accent-color" value={custom} onChange={event => setCustom(event.target.value)} maxLength={7} />
        <button type="submit">Применить</button>
      </div>{error && <p role="alert">{error}</p>}
    </form>
    <p role="status">Выбранные настройки сохраняются в этом браузере.</p>
    <div className={styles.settingsActions}>
      <button type="button" onClick={onReplayTour}>Открыть ассистента</button>
      <button onClick={onClose}>Вернуться в чат</button>
    </div>
  </section>;
}
