// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FormModal } from './FormModal';

describe('FormModal', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onClose.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(open = true, busy = false) {
    act(() => root.render(
      <FormModal
        open={open}
        title="Новая задача"
        eyebrow="Project Planner"
        description="Заполните поля и сохраните."
        busy={busy}
        onClose={onClose}
      >
        <label>
          Название
          <input name="title" defaultValue="" />
        </label>
        <button type="button">Сохранить</button>
      </FormModal>,
    ));
  }

  it('renders nothing while closed', () => {
    render(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('opens the overlay as a manual top-layer popover when supported', () => {
    // The fullscreen canvas is a popover too. A plain fixed overlay would be
    // painted behind it, so a toolbar button there would open an invisible form.
    const show = vi.fn();
    const hide = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      writable: true,
      value: show,
    });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      writable: true,
      value: hide,
    });
    try {
      render();
      const backdrop = container.querySelector<HTMLElement>('[popover]');
      expect(backdrop?.getAttribute('popover')).toBe('manual');
      expect(show).toHaveBeenCalledTimes(1);
      // The non-popover fallback (`display: grid`) must not leak into the
      // native path: the UA toggles visibility itself.
      expect(backdrop?.style.display).toBe('');
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
      Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    }
  });

  it('exposes a labelled modal dialog and focuses the first field', () => {
    render();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog?.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(container.querySelector(`#${titleId}`)?.textContent).toBe('Новая задача');
    expect(document.activeElement?.getAttribute('name')).toBe('title');
  });

  it('closes on Escape and on a backdrop click, but not on a click inside', () => {
    render();
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    act(() => {
      dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      dialog.parentElement?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ignores Escape, backdrop clicks and the close button while busy', () => {
    render(true, true);
    const close = [...container.querySelectorAll('button')]
      .find((item) => item.getAttribute('aria-label') === 'Закрыть окно') as HTMLButtonElement;
    expect(close.disabled).toBe(true);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    act(() => {
      container.querySelector('[role="dialog"]')?.parentElement
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('cycles Tab inside the dialog', () => {
    render();
    const buttons = [...container.querySelectorAll('button')];
    const close = buttons.find((item) => item.getAttribute('aria-label') === 'Закрыть окно') as HTMLButtonElement;
    const save = buttons.find((item) => item.textContent === 'Сохранить') as HTMLButtonElement;

    save.focus();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(close);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
      }));
    });
    expect(document.activeElement).toBe(save);
  });
});
