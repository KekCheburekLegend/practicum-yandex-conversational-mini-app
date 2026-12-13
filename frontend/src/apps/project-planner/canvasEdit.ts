import {
  assessPlan,
  findConflictsForTask,
  type PlannerAssessment,
  type PlannerDependency,
  type PlannerPlan,
  type PlannerTask,
} from '../../engines/projectPlanner';

/**
 * Turns a free timeline gesture into a plan that really starts where the user
 * dropped the bar.
 *
 * The backend schedule is computed by CPM: a task starts at the latest finish
 * of its predecessors, and `Task.start_day` is only an import hint. So a bar
 * can be placed anywhere only if the links that constrain it are changed too:
 *
 * - longer links (`lag_days`) push the task to the right. A link is widened by
 *   the *minimum* amount that reaches the dropped day, so both ends stay as
 *   early as possible.
 * - `start_to_start` links become `finish_to_start` when they pull the task to
 *   the right (a start-to-start link lets the successor start too early).
 * - shorter (negative) links pull the task to the left; they are only shortened
 *   when that does not make the predecessor overlap its own successor boundary.
 *
 * Every candidate plan is verified locally with the same CPM engine the canvas
 * renders. When nil of it places the task on the dropped start, the call
 * returns `ok: false` with a human-readable reason instead of a fake move.
 */

export const MIN_LAG = -30;
export const MAX_LAG = 90;

export type CanvasPlacement =
  | {
      ok: true;
      /** Links changed by this placement (empty when the day already matched). */
      links: PlannerDependency[];
      plan: PlannerPlan;
      start: number;
    }
  | { ok: false; reason: string; start: number };

function startOf(assessment: PlannerAssessment, taskId: string): number {
  return assessment.scheduled.find((task) => task.id === taskId)?.start_day ?? 0;
}

function taskById(plan: PlannerPlan, id: string): PlannerTask {
  return plan.tasks.find((task) => task.id === id) as PlannerTask;
}

function clampLag(value: number): number {
  return Math.min(MAX_LAG, Math.max(MIN_LAG, value));
}

/** Start day of `task` once the given links are patched, per the local CPM. */
export function simulatedStart(
  plan: PlannerPlan,
  patches: readonly PlannerDependency[],
  linkId: string,
): number {
  if (patches.length === 0) return startOf(assessPlan(plan), linkId);
  const patchById = new Map(patches.map((patch) => [patch.id, patch]));
  return startOf(
    assessPlan({
      ...plan,
      dependencies: plan.dependencies.map((dep) => patchById.get(dep.id) ?? dep),
    }),
    linkId,
  );
}

/**
 * The narrowest lag change on this link that lets `task` start on `target`.
 * Tries the shortest outgoing lag and the relation upgrade together, which is
 * what a "drop it here" gesture means for a start-to-start link.
 */
function widenedTo(
  plan: PlannerPlan,
  dep: PlannerDependency,
  target: number,
): PlannerDependency[] | null {
  const current = startOf(assessPlan(plan), dep.to_task_id);
  const delta = target - current;
  if (delta === 0) return [{ ...dep }];

  if (dep.relation === 'finish_to_start') {
    const wanted = dep.lag_days + delta;
    const lag = clampLag(wanted);
    if (lag !== dep.lag_days && simulatedStart(plan, [{ ...dep, lag_days: lag }], dep.to_task_id) === target) {
      return [{ ...dep, lag_days: lag }];
    }
    return null;
  }

  // start_to_start: upgrading to finish_to_start moves the successor by the
  // predecessor's duration; a positive lag on top lands it exactly on target.
  const predecessor = taskById(plan, dep.from_task_id);
  const lag = clampLag(target - startOf(assessPlan(plan), dep.from_task_id) - predecessor.duration_days);
  const upgraded: PlannerDependency = {
    ...dep,
    relation: 'finish_to_start',
    lag_days: lag,
  };
  if (simulatedStart(plan, [upgraded], dep.to_task_id) === target) return [upgraded];
  return null;
}

/**
 * Places a task so its bar starts on `target` day. `links` are the
 * dependencies the user must change; `desired` are the values chosen for a new
 * "after" link, which the caller sends as `update_task` + `add_dependency`.
 */
export function placeTask(
  plan: PlannerPlan,
  taskId: string,
  target: number,
): CanvasPlacement {
  const day = Math.max(0, Math.round(target));
  const assessment = assessPlan(plan);
  const start = startOf(assessment, taskId);

  // A dependency cycle freezes the schedule at day 0: refuse instead of
  // "moving" every task in the plan.
  if (assessment.conflicts.some((conflict) => conflict.type === 'cycle')) {
    return {
      ok: false,
      reason: 'В плане циклическая зависимость — сначала разорвите цикл.',
      start,
    };
  }
  if (start === day) return { ok: true, links: [], plan, start };

  const incoming = plan.dependencies.filter((dep) => dep.to_task_id === taskId);
  if (incoming.length === 0) {
    return {
      ok: false,
      reason:
        'У задачи нет предшественников, поэтому её нельзя сдвинуть связями. '
        + 'Добавьте зависимость в панели «Задачи, зависимости и дедлайн».',
      start,
    };
  }

  // Moving right: widen exactly one link by the smallest amount that reaches
  // the dropped day. The CPM start of the successor already encodes every
  // predecessor constraint, so a flat delta is enough for positive lags.
  if (day > start) {
    const delta = day - start;
    const capReason =
      `Чтобы начать в день ${day}, нужен сдвиг больше допустимых ${MAX_LAG} дней. `
      + 'Поставьте задачу раньше или измените предшественников.';
    let best: { dep: PlannerDependency; lag: number } | null = null;
    for (const dep of incoming) {
      const lag = clampLag(dep.lag_days + delta);
      if (lag === dep.lag_days) continue;
      if (!best || lag < best.lag) best = { dep, lag };
    }
    if (!best) {
      return {
        ok: false,
        reason: incoming.some((dep) => dep.lag_days + delta > MAX_LAG)
          ? capReason
          : 'Нет зависимости, через которую можно перенести старт задачи.',
        start,
      };
    }
    const patched: PlannerDependency = { ...best.dep, lag_days: best.lag };
    const patches = [patched];
    if (simulatedStart(plan, patches, taskId) !== day) {
      const widened = widenedTo(plan, best.dep, day);
      if (!widened) {
        const blocked = incoming.some((dep) => dep.lag_days + delta > MAX_LAG);
        return {
          ok: false,
          reason: blocked
            ? capReason
            : 'Другая зависимость держит задачу раньше — сдвиньте её первую.',
          start,
        };
      }
      patches.splice(0, patches.length, ...widened);
    }
    const patchById = new Map(patches.map((patch) => [patch.id, patch]));
    return {
      ok: true,
      links: patches,
      plan: {
        ...plan,
        dependencies: plan.dependencies.map((dep) => patchById.get(dep.id) ?? dep),
      },
      start: simulatedStart(plan, patches, taskId),
    };
  }

  // Moving left: shorten the longest link toward the target, never below the
  // negative-lag floor.
  let best: { dep: PlannerDependency; lag: number } | null = null;
  for (const dep of incoming) {
    const lag = clampLag(dep.lag_days - (start - day));
    if (lag === dep.lag_days) continue;
    if (!best || lag > best.lag) best = { dep, lag };
  }
  if (!best) {
    return {
      ok: false,
      reason:
        'Левее не сдвинуть: предшественник уже начинается в тот же день '
        + `(старт задачи не может быть раньше нуля).`,
      start,
    };
  }
  const patched: PlannerDependency = { ...best.dep, lag_days: best.lag };
  if (simulatedStart(plan, [patched], taskId) !== day) {
    return {
      ok: false,
      reason: 'Другая зависимость не даёт начать раньше — сначала измените её.',
      start,
    };
  }
  return {
    ok: true,
    links: [patched],
    plan: {
      ...plan,
      dependencies: plan.dependencies.map((dep) => (dep.id === patched.id ? patched : dep)),
    },
    // CPM floors starts at day 0, so a negative lag can stop short of `day`;
    // report the day the plan really produces.
    start: simulatedStart(plan, [patched], taskId),
  };
}

/**
 * Links the selected task to another task so it starts at `startDay`: used by
 * the "поставить после…" quick action, where the dropped predecessor runs
 * exactly up to the task.
 */
export function linkAfter(
  plan: PlannerPlan,
  taskId: string,
  fromTaskId: string,
  startDay: number,
): PlannerDependency {
  const existing = plan.dependencies.find(
    (dep) => dep.from_task_id === fromTaskId && dep.to_task_id === taskId,
  );
  const baseId = `${fromTaskId}-${taskId}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
  let id = existing?.id ?? baseId;
  if (!existing && plan.dependencies.some((dep) => dep.id === id)) {
    id = `${baseId}-${plan.dependencies.length + 1}`.slice(0, 64);
  }
  return {
    id,
    from_task_id: fromTaskId,
    to_task_id: taskId,
    relation: 'start_to_start',
    lag_days: clampLag(startDay - startOf(assessPlan(plan), fromTaskId)),
  };
}

/**
 * A free dependency id for replacing `link` (the server rejects duplicate ids,
 * so a patched link is added under this id and the old one is removed after).
 */
export function nextLinkId(plan: PlannerPlan, link: PlannerDependency): string {
  const base = link.id.replace(/-\d+$/, '').slice(0, 50);
  for (let suffix = 1; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!plan.dependencies.some((dep) => dep.id === candidate)) return candidate;
  }
  return `${base}-${Date.now()}`.slice(0, 64);
}

function describeLink(dep: PlannerDependency): string {
  const arrow = dep.relation === 'finish_to_start' ? 'после' : 'вместе с';
  const lag = dep.lag_days === 0 ? '' : ` ${dep.lag_days > 0 ? '+' : ''}${dep.lag_days} дн.`;
  return `${dep.from_task_id} → ${dep.to_task_id} (${arrow}${lag})`;
}

/** One-line status after a canvas move, mirroring what was actually saved. */
export function placementNotice(
  plan: PlannerPlan,
  taskId: string,
  placement: CanvasPlacement,
  target: number,
): string {
  const title = taskById(plan, taskId)?.title ?? taskId;
  if (!placement.ok) return `Задача ${taskId} осталась на дне ${placement.start}. ${placement.reason}`;
  if (placement.links.length === 0) return `Задача ${taskId} уже начиналась в день ${placement.start}.`;
  const landed = placement.start === target
    ? ''
    : ` (дальше «нуля» плана нельзя — фактически день ${placement.start})`;
  return (
    `«${title}» сохраняется со дня ${placement.start}${landed}: ` +
    `${placement.links.map(describeLink).join(', ')}.`
  );
}

/** Conflicts introduced by placing the selected task, for the live preview. */
export function conflictsAfter(
  plan: PlannerPlan,
  taskId: string,
): ReturnType<typeof findConflictsForTask> {
  return findConflictsForTask(assessPlan(plan), taskId);
}
