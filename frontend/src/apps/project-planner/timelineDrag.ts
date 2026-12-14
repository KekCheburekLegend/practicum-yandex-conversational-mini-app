import type { ScheduledTask } from '../../engines/projectPlanner';

/**
 * Canvas-side scheduling preview for direct manipulation.
 *
 * The backend owns the schedule: start/end come from CPM and `Task.start_day`
 * is only an imported hint. So dragging a bar gives the local preview below and
 * turns the user's intent into a duration change (`update_task`), the one lever
 * the state contract actually supports. No API fields are invented here.
 */

export type TimelineDragMode = 'move' | 'resize';

/** Converts a horizontal drag delta into whole days on the timeline. */
export function daysFromPixels(deltaX: number, trackWidth: number, totalDays: number): number {
  if (!(trackWidth > 0) || !(totalDays > 0)) return 0;
  return Math.round((deltaX / trackWidth) * totalDays);
}

/** Start/end after dragging, clamped so a bar never leaves the timeline. */
export function previewSpan(
  task: Pick<ScheduledTask, 'start_day' | 'duration_days'>,
  mode: TimelineDragMode,
  days: number,
): { start: number; end: number } {
  if (mode === 'resize') {
    const duration = Math.min(365, Math.max(1, task.duration_days + days));
    return { start: task.start_day, end: task.start_day + duration };
  }
  const start = Math.max(0, task.start_day + days);
  return { start, end: start + task.duration_days };
}

/**
 * The persisted change for a released drag: moving a bar forward pushes the
 * predecessor's duration so the successor starts where it was dropped.
 * Moving left stays a preview — CPM would pull the task back.
 */
export function dragPatch(
  task: Pick<ScheduledTask, 'start_day' | 'duration_days'>,
  mode: TimelineDragMode,
  days: number,
): { duration_days: number } | null {
  if (mode === 'resize') {
    const duration = Math.min(365, Math.max(1, task.duration_days + days));
    return duration === task.duration_days ? null : { duration_days: duration };
  }
  const duration = task.duration_days + days;
  if (days <= 0 || duration === task.duration_days || duration > 365) return null;
  return { duration_days: duration };
}

/** One-line explanation of what a committed drag actually changed. */
export function dragNotice(
  task: Pick<ScheduledTask, 'id' | 'start_day' | 'duration_days'>,
  mode: TimelineDragMode,
  days: number,
  patch: { duration_days: number } | null,
): string {
  if (!patch) {
    return `Позицию задачи ${task.id} задаёт расчёт зависимостей (CPM): после отпускания она возвращается на своё место. Меняется длительность.`;
  }
  if (mode === 'resize') {
    return `Длительность ${task.id}: ${task.duration_days} → ${patch.duration_days} дн., зависимые задачи пересчитаны.`;
  }
  const target = previewSpan(task, 'move', days).start;
  return `Задача ${task.id} сдвинута к дню ${target}: длительность поднята до ${patch.duration_days} дн., чтобы сдвинуть её и зависимые задачи.`;
}
