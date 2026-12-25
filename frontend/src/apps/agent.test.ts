import { describe, expect, it } from 'vitest';

import {
  CONFIRMATION_ALREADY_DECIDED_ERROR,
  CONFIRMATION_REJECTED_ERROR,
  CONFIRMATION_STALE_ERROR,
  settlePendingConfirmation,
  type CollaborateResult,
} from './agent';

function result(overrides: Partial<CollaborateResult> = {}): CollaborateResult {
  return {
    status: 'completed',
    agent_id: 'studio',
    reply_text: 'Готово.',
    state_version: 5,
    applied_operations: [],
    pending_confirmations: [
      {
        confirmation_id: '1',
        operation: { action: 'delete_task', task_id: 't1' },
        rationale: 'Удалить задачу',
      },
      {
        confirmation_id: '2',
        operation: { action: 'bulk_shift_durations' },
        rationale: 'Сдвинуть сроки',
      },
    ],
    rejected_operations: [],
    proposed_operations: [],
    warnings: [],
    handoff_to_app: null,
    ...overrides,
  };
}

describe('settlePendingConfirmation', () => {
  it('keeps other pending operations from the same batch after a version bump', () => {
    const next = settlePendingConfirmation(result(), '1', 'approve', 6);

    expect(next.state_version).toBe(6);
    expect(next.applied_operations).toEqual([
      { operation: { action: 'delete_task', task_id: 't1' }, rationale: 'Удалить задачу' },
    ]);
    expect(next.pending_confirmations).toEqual([
      {
        confirmation_id: '2',
        operation: { action: 'bulk_shift_durations' },
        rationale: 'Сдвинуть сроки',
        expected_version: 6,
      },
    ]);
    expect(next.rejected_operations).toEqual([]);
  });

  it('applies several approved operations one after another', () => {
    const afterFirst = settlePendingConfirmation(result(), '1', 'approve', 6);
    const afterSecond = settlePendingConfirmation(afterFirst, '2', 'approve', 7);

    expect(afterSecond.state_version).toBe(7);
    expect(afterSecond.applied_operations).toEqual([
      { operation: { action: 'delete_task', task_id: 't1' }, rationale: 'Удалить задачу' },
      { operation: { action: 'bulk_shift_durations' }, rationale: 'Сдвинуть сроки' },
    ]);
    expect(afterSecond.pending_confirmations).toEqual([]);
    expect(afterSecond.rejected_operations).toEqual([]);
  });

  it('keeps other pending confirmations when approval does not bump the version (export)', () => {
    const next = settlePendingConfirmation(
      result({
        pending_confirmations: [
          { confirmation_id: 'export', operation: { action: 'export' } },
          { confirmation_id: '2', operation: { action: 'delete_task' } },
        ],
      }),
      'export',
      'approve',
      5,
    );

    expect(next.state_version).toBe(5);
    expect(next.applied_operations).toEqual([{ operation: { action: 'export' } }]);
    expect(next.pending_confirmations).toEqual([
      { confirmation_id: '2', operation: { action: 'delete_task' } },
    ]);
    expect(next.rejected_operations).toEqual([]);
  });

  it('rejects only the chosen confirmation and leaves the others pending', () => {
    const next = settlePendingConfirmation(result(), '2', 'reject', 5);

    expect(next.state_version).toBe(5);
    expect(next.applied_operations).toEqual([]);
    expect(next.pending_confirmations).toEqual([
      {
        confirmation_id: '1',
        operation: { action: 'delete_task', task_id: 't1' },
        rationale: 'Удалить задачу',
      },
    ]);
    expect(next.rejected_operations).toEqual([
      {
        operation: { action: 'bulk_shift_durations' },
        rationale: 'Сдвинуть сроки',
        error: CONFIRMATION_REJECTED_ERROR,
      },
    ]);
  });

  it('marks a same-version stale target as already decided without touching the rest', () => {
    const next = settlePendingConfirmation(result(), '1', 'stale', 5);

    expect(next.pending_confirmations).toHaveLength(1);
    expect(next.pending_confirmations[0].confirmation_id).toBe('2');
    expect(next.rejected_operations).toEqual([
      {
        operation: { action: 'delete_task', task_id: 't1' },
        rationale: 'Удалить задачу',
        error: CONFIRMATION_ALREADY_DECIDED_ERROR,
      },
    ]);
  });

  it('marks every pending confirmation stale when a conflict reveals a newer version', () => {
    const next = settlePendingConfirmation(result(), '1', 'stale', 7);

    expect(next.state_version).toBe(7);
    expect(next.pending_confirmations).toEqual([]);
    expect(next.applied_operations).toEqual([]);
    expect(next.rejected_operations).toEqual([
      {
        operation: { action: 'bulk_shift_durations' },
        rationale: 'Сдвинуть сроки',
        error: CONFIRMATION_STALE_ERROR,
      },
      {
        operation: { action: 'delete_task', task_id: 't1' },
        rationale: 'Удалить задачу',
        error: CONFIRMATION_STALE_ERROR,
      },
    ]);
  });

  it('updates the version even when the confirmation is no longer on the card', () => {
    const original = result();
    const next = settlePendingConfirmation(original, 'missing', 'approve', 9);

    expect(next.state_version).toBe(9);
    expect(next.pending_confirmations).toBe(original.pending_confirmations);
    expect(next.applied_operations).toEqual([]);
  });
});
