import { describe, expect, it } from 'vitest';

import { daysFromPixels, dragNotice, dragPatch, previewSpan } from './timelineDrag';

const TASK = { id: 't1', start_day: 4, duration_days: 3 };

describe('timeline drag math', () => {
  it('converts pixels into whole days at the current track width', () => {
    expect(daysFromPixels(100, 400, 20)).toBe(5);
    expect(daysFromPixels(-60, 400, 20)).toBe(-3);
    expect(daysFromPixels(3, 400, 20)).toBe(0);
    expect(daysFromPixels(100, 0, 20)).toBe(0);
    expect(daysFromPixels(100, 400, 0)).toBe(0);
  });

  it('previews a forward move without touching the duration', () => {
    expect(previewSpan(TASK, 'move', 2)).toEqual({ start: 6, end: 9 });
  });

  it('clamps a move preview at day zero', () => {
    expect(previewSpan(TASK, 'move', -10)).toEqual({ start: 0, end: 3 });
  });

  it('previews a resize from the right edge', () => {
    expect(previewSpan(TASK, 'resize', 4)).toEqual({ start: 4, end: 11 });
    expect(previewSpan(TASK, 'resize', -10)).toEqual({ start: 4, end: 5 });
  });

  it('persists a forward move as a duration change', () => {
    expect(dragPatch(TASK, 'move', 3)).toEqual({ duration_days: 6 });
  });

  it('does not persist a move that CPM would undo', () => {
    expect(dragPatch(TASK, 'move', 0)).toBeNull();
    expect(dragPatch(TASK, 'move', -2)).toBeNull();
  });

  it('persists only real resize changes and respects the duration cap', () => {
    expect(dragPatch(TASK, 'resize', 0)).toBeNull();
    expect(dragPatch(TASK, 'resize', 2)).toEqual({ duration_days: 5 });
    expect(dragPatch(TASK, 'resize', 400)).toEqual({ duration_days: 365 });
  });

  it('explains both committed and rejected gestures', () => {
    expect(dragNotice(TASK, 'resize', 2, { duration_days: 5 })).toContain('3 → 5');
    expect(dragNotice(TASK, 'move', 3, { duration_days: 6 })).toContain('дню 7');
    expect(dragNotice(TASK, 'move', -2, null)).toContain('CPM');
  });
});
