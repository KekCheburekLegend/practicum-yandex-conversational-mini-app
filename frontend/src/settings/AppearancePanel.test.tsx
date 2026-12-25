// @vitest-environment jsdom
import { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { AppearancePanel } from './AppearancePanel';
import { CAT_ACCENT, DEFAULT_APPEARANCE, type Theme } from './useAppearance';

afterEach(() => {
  document.body.innerHTML = '';
});

function Harness() {
  const [theme, setTheme] = useState<Theme>(DEFAULT_APPEARANCE.theme);
  const [accent, setAccent] = useState(DEFAULT_APPEARANCE.accent);
  return (
    <AppearancePanel
      theme={theme}
      accent={accent}
      setTheme={setTheme}
      setAccent={setAccent}
      onReplayTour={() => {}}
      onClose={() => {}}
    />
  );
}

function button(container: HTMLElement, label: string) {
  return Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.replace('●', '').replace(/\s+/g, ' ').trim() === label,
  ) as HTMLButtonElement;
}

it('offers the cute cats mode and pairs it with the strawberry accent', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<Harness />));
    expect(button(container, 'Котики')).toBeTruthy();
    expect(button(container, 'Тёмная')).toBeTruthy();
    expect(button(container, 'Светлая')).toBeTruthy();
    expect(button(container, 'Системная')).toBeTruthy();
    expect(button(container, 'Strawberry Milk').getAttribute('aria-pressed')).toBe('false');

    act(() => button(container, 'Котики').click());
    expect(button(container, 'Котики').getAttribute('aria-pressed')).toBe('true');
    expect(button(container, 'Strawberry Milk').getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Включён стиль «Милые котики»');
    expect((container.querySelector('#accent-color') as HTMLInputElement).value).toBe(CAT_ACCENT);
    expect(container.querySelector('svg[aria-label="Милый котёнок в розовом платочке"]')).toBeTruthy();

    act(() => button(container, 'Светлая').click());
    expect(button(container, 'Светлая').getAttribute('aria-pressed')).toBe('true');
    expect(button(container, 'Graphite').getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).not.toContain('Включён стиль «Милые котики»');
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
