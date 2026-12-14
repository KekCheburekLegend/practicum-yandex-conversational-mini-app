import { describe, expect, it } from 'vitest';
import type { PlannerPlan } from '../../engines/projectPlanner';
import { linkAfter, nextLinkId, placeTask, simulatedStart } from './canvasEdit';

/** a (3д) → b (2д) → c (4д), no deadline. */
function chain(): PlannerPlan {
  return {
    title: 'Цепочка',
    target_deadline_day: null,
    tasks: [
      { id: 'a', title: 'A', assignee: 'Ann', duration_days: 3 },
      { id: 'b', title: 'B', assignee: 'Ann', duration_days: 2 },
      { id: 'c', title: 'C', assignee: 'Ann', duration_days: 4 },
    ],
    dependencies: [
      { id: 'a-b', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
      { id: 'b-c', from_task_id: 'b', to_task_id: 'c', relation: 'finish_to_start', lag_days: 0 },
    ],
  };
}

describe('placeTask', () => {
  it('keeps the plan unchanged when the bar is dropped on its own day', () => {
    const result = placeTask(chain(), 'b', 3);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.links).toEqual([]);
    expect(result.start).toBe(3);
  });

  it('widens the smallest lag when a bar is dragged to the right', () => {
    const plan = chain();
    const result = placeTask(plan, 'c', 12);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.links).toHaveLength(1);
    expect(result.links[0]).toMatchObject({ id: 'b-c', lag_days: 7 });
    expect(simulatedStart(plan, result.links, 'c')).toBe(12);
  });

  it('picks the link that needs the smallest shift', () => {
    const plan = chain();
    plan.dependencies = [
      plan.dependencies[0],
      { id: 'a-c', from_task_id: 'a', to_task_id: 'c', relation: 'finish_to_start', lag_days: 0 },
    ];
    const result = placeTask(plan, 'c', 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.links[0].id).toBe('a-c');
    expect(result.links[0].lag_days).toBe(7);
    expect(result.start).toBe(10);
  });

  it('refuses a shift beyond the lag ceiling instead of faking a move', () => {
    const plan = chain();
    const result = placeTask(plan, 'c', 500);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.start).toBe(5);
    expect(result.reason).toMatch(/90/);
  });

  it('refuses to move inside a dependency cycle', () => {
    const plan = chain();
    plan.dependencies.push({
      id: 'c-a',
      from_task_id: 'c',
      to_task_id: 'a',
      relation: 'finish_to_start',
      lag_days: 0,
    });
    const result = placeTask(plan, 'b', 10);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/цикл/);
  });

  it('pulls a bar left with a negative lag', () => {
    // a → c with +5 lag: c starts at day 8, the test drags it back to 5.
    const plan = chain();
    plan.dependencies = [
      { id: 'a-c', from_task_id: 'a', to_task_id: 'c', relation: 'finish_to_start', lag_days: 5 },
    ];
    const later = placeTask(plan, 'c', 13);
    expect(later.ok).toBe(true);
    if (!later.ok) return;
    expect(later.links[0]).toMatchObject({ id: 'a-c', lag_days: 10 });
    expect(later.start).toBe(13);

    const left = placeTask(later.plan, 'c', 10);
    expect(left.ok).toBe(true);
    if (!left.ok) return;
    expect(left.links[0].lag_days).toBe(7);
    expect(left.start).toBe(10);
  });

  it('stops at day 0 when a negative lag cannot go lower', () => {
    const plan = chain();
    const left = placeTask(plan, 'b', 0);
    expect(left.ok).toBe(true);
    if (!left.ok) return;
    expect(left.links[0].lag_days).toBe(-3);
    expect(left.start).toBe(0);
    expect(placeTask(left.plan, 'b', 0).ok).toBe(true);
  });

  it('reports a task without predecessors as immovable', () => {
    const result = placeTask(chain(), 'a', 5);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.start).toBe(0);
  });
});

describe('linkAfter', () => {
  it('creates a start_to_start link that lands on the requested start', () => {
    const plan = chain();
    const dep = linkAfter(plan, 'c', 'a', 5);
    expect(dep).toMatchObject({
      from_task_id: 'a',
      to_task_id: 'c',
      relation: 'start_to_start',
      lag_days: 5,
    });
    expect(simulatedStart(plan, [dep], 'c')).toBe(5);
  });
});

describe('nextLinkId', () => {
  it('returns an id no dependency uses yet', () => {
    const plan = chain();
    const patched = nextLinkId(plan, { ...plan.dependencies[0], lag_days: 4 });
    expect(patched).not.toBe('a-b');
    expect(plan.dependencies.some((dep) => dep.id === patched)).toBe(false);
  });
});
