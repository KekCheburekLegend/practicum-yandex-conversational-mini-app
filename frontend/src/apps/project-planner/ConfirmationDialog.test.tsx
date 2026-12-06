// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectPlannerConfirmation } from '../../api/types';
import { ConfirmationDialog } from './ConfirmationDialog';
import type { FullPlannerOperation } from './plannerActions';

const confirmation: ProjectPlannerConfirmation = {
  id: '42',
  status: 'pending',
  expected_version: 3,
  operation: { action: 'delete_task', task_id: 't1' },
};

const operation: FullPlannerOperation = { action: 'delete_task', task_id: 't1' };

describe('planner confirmation dialog', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onApprove = vi.fn();
  const onReject = vi.fn();
  const onClose = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onApprove.mockClear();
    onReject.mockClear();
    onClose.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(error: string | null = null) {
    act(() => root.render(
      <ConfirmationDialog
        confirmation={confirmation}
        operation={operation}
        busy={false}
        error={error}
        onApprove={onApprove}
        onReject={onReject}
        onClose={onClose}
      />,
    ));
  }

  function button(label: string): HTMLButtonElement {
    const found = [...container.querySelectorAll('button')]
      .find((item) => item.textContent?.trim() === label);
    if (!found) throw new Error(`Button ${label} not found`);
    return found as HTMLButtonElement;
  }

  it('renders an accessible dialog with operation details and decision buttons', () => {
    render();

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(container.textContent).toContain('Подтвердите критическую операцию');
    expect(container.textContent).toContain('delete_task');
    expect(container.textContent).toContain('42');
    expect(container.querySelector('[aria-label="Детали операции"]')?.textContent)
      .toContain('t1');

    act(() => button('Подтвердить').click());
    expect(onApprove).toHaveBeenCalledTimes(1);
    act(() => button('Отклонить').click());
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('shows an error and closes with Escape', () => {
    render('Сервер недоступен');
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('Сервер недоступен');

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
