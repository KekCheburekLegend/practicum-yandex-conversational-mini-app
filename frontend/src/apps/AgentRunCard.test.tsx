// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CollaborateResult } from './agent';
import { AgentRunCard, type AgentRun } from './AgentRunCard';

function makeRun(overrides: Partial<CollaborateResult> = {}): AgentRun {
  return {
    state: 'done',
    instruction: 'удали дубликат',
    result: {
      status: 'completed',
      agent_id: 'studio',
      reply_text: 'Нашёл дубликат утверждения.',
      state_version: 5,
      applied_operations: [],
      pending_confirmations: [
        {
          confirmation_id: '42',
          operation: { action: 'delete_claim', claim_id: 'claim-1' },
          rationale: 'Дубликат утверждения',
        },
      ],
      rejected_operations: [],
      proposed_operations: [],
      warnings: [],
      handoff_to_app: null,
      ...overrides,
    },
  };
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button'))
    .find((item) => item.textContent?.trim() === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  return button;
}

describe('AgentRunCard confirmations', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(
    run: AgentRun,
    props: {
      onReview?: (() => void) | null;
      onDecide?: (id: string, decision: 'approve' | 'reject') => Promise<void> | void;
      onDecideAll?: (decision: 'approve' | 'reject') => Promise<void> | void;
    } = {},
  ) {
    act(() => root.render(<AgentRunCard run={run} {...props} />));
  }

  it('approves a pending operation, disables buttons while busy and resets afterwards', async () => {
    let resolveDecision!: () => void;
    const onDecide = vi.fn(() => new Promise<void>((resolve) => {
      resolveDecision = resolve;
    }));
    render(makeRun(), { onDecide });

    expect(container.textContent).toContain('Ждёт подтверждения · 1');
    expect(container.textContent).toContain('удалено утверждение');
    expect(container.textContent).toContain('Дубликат утверждения');

    const approve = findButton(container, 'Подтвердить');
    const reject = findButton(container, 'Отклонить');

    act(() => approve.click());
    expect(onDecide).toHaveBeenCalledWith('42', 'approve');
    expect(approve.disabled).toBe(true);
    expect(reject.disabled).toBe(true);
    expect(approve.textContent?.trim()).toBe('Подтверждаю…');
    expect(reject.textContent?.trim()).toBe('Отклонить');

    await act(async () => {
      resolveDecision();
      await Promise.resolve();
    });
    expect(approve.disabled).toBe(false);
    expect(reject.disabled).toBe(false);
    expect(approve.textContent?.trim()).toBe('Подтвердить');
  });

  it('passes reject with the confirmation id', async () => {
    const onDecide = vi.fn();
    render(makeRun(), { onDecide });

    await act(async () => {
      findButton(container, 'Отклонить').click();
      await Promise.resolve();
    });
    expect(onDecide).toHaveBeenCalledWith('42', 'reject');
  });

  it('confirms or rejects the whole batch from one control', async () => {
    const onDecide = vi.fn();
    const onDecideAll = vi.fn();
    render(makeRun({
      pending_confirmations: [
        { confirmation_id: '42', operation: { action: 'delete_claim', claim_id: 'claim-1' } },
        { confirmation_id: '43', operation: { action: 'bulk_delete_links' } },
      ],
    }), { onDecide, onDecideAll });

    expect(container.textContent).toContain('Ждёт подтверждения · 2');
    await act(async () => {
      findButton(container, 'Подтвердить всё').click();
      await Promise.resolve();
    });
    expect(onDecideAll).toHaveBeenCalledWith('approve');
    expect(onDecide).not.toHaveBeenCalled();

    await act(async () => {
      findButton(container, 'Отклонить всё').click();
      await Promise.resolve();
    });
    expect(onDecideAll).toHaveBeenLastCalledWith('reject');
  });

  it('shows a failed confirmation without losing the card', async () => {
    const onDecide = vi.fn(() => Promise.reject(new Error('Сессия уже изменилась.')));
    render(makeRun(), { onDecide });

    await act(async () => {
      findButton(container, 'Подтвердить').click();
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('Сессия уже изменилась.');
    expect(container.textContent).toContain('Нашёл дубликат утверждения.');
  });

  it('falls back to manual review when a pending item has no confirmation id', () => {
    const onReview = vi.fn();
    render(makeRun({
      pending_confirmations: [
        { confirmation_id: null, operation: { action: 'delete_claim' }, rationale: 'Дубликат' },
      ],
    }), { onDecide: vi.fn(), onReview });

    expect(container.textContent).toContain('подтвердите вручную в mini-app');
    expect(Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim()))
      .toEqual(['Проверить в mini-app']);

    act(() => findButton(container, 'Проверить в mini-app').click());
    expect(onReview).toHaveBeenCalledOnce();
  });

  it('renders applied and rejected confirmations after they settle', () => {
    render(makeRun({
      state_version: 6,
      applied_operations: [
        { operation: { action: 'delete_claim' }, rationale: 'Дубликат утверждения' },
      ],
      pending_confirmations: [],
      rejected_operations: [
        {
          operation: { action: 'bulk_delete_links' },
          rationale: 'Устаревшие связи',
          error: 'Операция устарела: состояние сессии изменилось после запроса.',
        },
      ],
    }));

    expect(container.textContent).toContain('Применено · 1');
    expect(container.textContent).not.toContain('Ждёт подтверждения');
    expect(container.textContent).toContain('Отклонено · 1');
    expect(container.textContent).toContain('устарела');
    expect(container.textContent).toContain('удалены связи');
    expect(container.textContent).toContain('версия 6');
  });
});
