import { useState } from 'react';
import type { Theme } from './useAppearance';
import styles from '../App.module.css';
const colors = [['#4b596e', 'Graphite'], ['#5267df', 'Studio Blue'], ['#8b5cf6', 'Electric Violet'], ['#06b6d4', 'Neon Cyan'], ['#10b981', 'Emerald Mint'],
  ['#f59e0b', 'Amber Gold'], ['#f43f5e', 'Crimson Coral'], ['#64748b', 'Monochrome']];
export function AppearancePanel({ theme, accent, setTheme, setAccent, onReplayTour, onClose }: {
  theme: Theme; accent: string; setTheme: (theme: Theme) => void; setAccent: (color: string) => void;
  onReplayTour: () => void; onClose: () => void;
}) {
  const [custom, setCustom] = useState(accent);
  const [error, setError] = useState('');
  return <section className={styles.settings} aria-labelledby="settings-title">
    <h1 id="settings-title">Персонализация</h1><p>Настройка темы и акцентного цвета рабочего пространства</p>
    <fieldset><legend>Режим интерфейса</legend><div className={styles.choices}>
      {(['dark', 'light', 'system'] as const).map((value, i) => <button key={value} aria-pressed={theme === value}
        onClick={() => setTheme(value)}>{['Тёмная', 'Светлая', 'Системная'][i]}</button>)}
    </div></fieldset>
    <fieldset><legend>Цвет темы</legend><div className={styles.choices}>
      {colors.map(([color, name]) => <button key={color} aria-pressed={accent === color} onClick={() => { setAccent(color); setCustom(color); }}>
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
      <button type="button" onClick={onReplayTour}>Пройти вводный тур снова</button>
      <button onClick={onClose}>Вернуться в чат</button>
    </div>
  </section>;
}
