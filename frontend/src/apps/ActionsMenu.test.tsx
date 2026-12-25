// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionsMenu } from './ActionsMenu';

describe('ActionsMenu', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSelect = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onSelect.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(disabled = false) {
    act(() => root.render(
      <ActionsMenu
        label="Действия"
        items={[{ id: 'export', label: 'Экспорт', onSelect, disabled }]}
      />,
    ));
    const summary = container.querySelector('summary') as HTMLElement;
    const details = container.querySelector('details') as HTMLDetailsElement;
    const item = container.querySelector('[role="menuitem"]') as HTMLButtonElement;
    return { summary, details, item };
  }

  it('opens on the trigger and runs the chosen action', () => {
    const { summary, details, item } = render();
    expect(details.open).toBe(false);

    act(() => summary.click());
    expect(details.open).toBe(true);

    act(() => item.click());
    expect(onSelect).toHaveBeenCalledOnce();
    expect(details.open).toBe(false);
  });

  it('closes with Escape and returns focus to the trigger', () => {
    const { summary, details, item } = render();
    act(() => summary.click());
    expect(details.open).toBe(true);

    act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it('does not run a disabled action', () => {
    const { summary, item } = render(true);
    act(() => summary.click());
    expect(item.disabled).toBe(true);
    act(() => item.click());
    expect(onSelect).not.toHaveBeenCalled();
  });
});
