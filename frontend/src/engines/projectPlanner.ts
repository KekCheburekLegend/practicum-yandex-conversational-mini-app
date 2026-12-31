/**
 * Client-side Project Planner engine.
 *
 * Mirrors `backend/project_planner/planner.py`: CPM scheduling, critical path,
 * conflict detection and the non-mutating operation reducer. The helpers at the
 * bottom produce props for the Schema Renderer `graph`, `timeline` and `table`
 * primitives.
 */

export type PlannerRelation = 'finish_to_start' | 'start_to_start';

export interface PlannerTask {
  id: string;
  title: string;
  assignee: string;
  duration_days: number;
  start_day?: number;
  end_day?: number;
  deadline_day?: number;
  x?: number;
  y?: number;
}

export interface PlannerDependency {
  id: string;
  from_task_id: string;
  to_task_id: string;
  relation: PlannerRelation;
  lag_days: number;
}

export interface PlannerPlan {
  title: string;
  target_deadline_day?: number | null;
  tasks: PlannerTask[];
  dependencies: PlannerDependency[];
}

export interface ScheduledTask extends PlannerTask {
  start_day: number;
  end_day: number;
  slack_days: number;
  is_critical: boolean;
  has_conflict: boolean;
}

export type PlannerEdge = PlannerDependency & {
  is_critical: boolean;
  has_conflict: boolean;
};

export type PlannerConflictType =
  | 'cycle'
  | 'deadline_overrun'
  | 'assignee_overload'
  | 'negative_gap'
  | 'dependency_overlap';

export type PlannerConflictSeverity = 'critical' | 'warning';

export interface PlannerConflict {
  id: string;
  type: PlannerConflictType;
  severity: PlannerConflictSeverity;
  task_ids: string[];
  message: string;
}

export interface PlannerAssessment {
  scheduled: ScheduledTask[];
  edges: PlannerEdge[];
  critical_path: string[];
  total_duration_days: number;
  conflicts: PlannerConflict[];
}

export type PlannerTaskUpdate = Partial<Omit<PlannerTask, 'id'>> & { id: string };

export type PlannerOperation =
  | { action: 'add_task'; task: PlannerTask }
  | { action: 'update_task'; task: PlannerTaskUpdate }
  | { action: 'add_dependency'; dependency: PlannerDependency }
  | { action: 'remove_dependency'; dependency_id: string }
  | { action: 'set_deadline'; target_deadline_day: number | null }
  | { action: 'delete_task'; task_id: string }
  | { action: 'bulk_shift_durations'; task_ids: string[]; delta_days: number }
  | { action: 'export' };

export interface PlannerGraphNode {
  id: string;
  label: string;
  x?: number;
  y?: number;
  critical?: boolean;
  conflict?: boolean;
}

export interface PlannerGraphEdge {
  from: string;
  to: string;
  label?: string;
}

export interface PlannerGraph {
  title: string;
  nodes: PlannerGraphNode[];
  edges: PlannerGraphEdge[];
}

export interface PlannerTimeline {
  items: { date: string; text: string }[];
}

export interface PlannerTable {
  columns: string[];
  rows: string[][];
}

export const PLANNER_TABLE_COLUMNS = [
  'ID',
  'Задача',
  'Исполнитель',
  'Старт',
  'Финиш',
  'Резерв',
  'Критическая',
] as const;

const UNASSIGNED = 'Unassigned';
const IDENTIFIER = /^[a-zA-Z0-9_-]{1,64}$/;

function normalizeTask(task: PlannerTask): PlannerTask {
  const assignee = typeof task.assignee === 'string' ? task.assignee.trim() : '';
  const normalized: PlannerTask = {
    id: task.id,
    title: task.title,
    assignee: assignee || UNASSIGNED,
    duration_days: task.duration_days,
  };
  if (typeof task.start_day === 'number') normalized.start_day = task.start_day;
  if (typeof task.end_day === 'number') normalized.end_day = task.end_day;
  if (typeof task.deadline_day === 'number') normalized.deadline_day = task.deadline_day;
  if (typeof task.x === 'number') normalized.x = task.x;
  if (typeof task.y === 'number') normalized.y = task.y;
  return normalized;
}

function normalizeDependency(dep: PlannerDependency): PlannerDependency {
  return {
    id: dep.id,
    from_task_id: dep.from_task_id,
    to_task_id: dep.to_task_id,
    relation: dep.relation === 'start_to_start' ? 'start_to_start' : 'finish_to_start',
    lag_days: typeof dep.lag_days === 'number' && Number.isFinite(dep.lag_days) ? dep.lag_days : 0,
  };
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Computes the deterministic schedule, critical path and conflicts.
 * The input plan is never mutated.
 */
export function assessPlan(plan: PlannerPlan): PlannerAssessment {
  const taskList = (plan.tasks ?? []).map(normalizeTask);
  const tasksMap = new Map<string, PlannerTask>();
  for (const task of taskList) tasksMap.set(task.id, task);

  const dependencies = (plan.dependencies ?? [])
    .map(normalizeDependency)
    .filter(dep => tasksMap.has(dep.from_task_id) && tasksMap.has(dep.to_task_id));

  const inDegree = new Map<string, number>();
  for (const task of taskList) {
    if (!inDegree.has(task.id)) inDegree.set(task.id, 0);
  }

  const outgoing = new Map<string, PlannerDependency[]>();
  const incoming = new Map<string, PlannerDependency[]>();
  for (const dep of dependencies) {
    pushTo(outgoing, dep.from_task_id, dep);
    pushTo(incoming, dep.to_task_id, dep);
    inDegree.set(dep.to_task_id, (inDegree.get(dep.to_task_id) ?? 0) + 1);
  }

  // Kahn's topological sort; queue order follows task/dependency input order.
  const queue = [...inDegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
  const topoOrder: string[] = [];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    topoOrder.push(current);
    for (const dep of outgoing.get(current) ?? []) {
      const nextDegree = (inDegree.get(dep.to_task_id) ?? 0) - 1;
      inDegree.set(dep.to_task_id, nextDegree);
      if (nextDegree === 0) queue.push(dep.to_task_id);
    }
  }

  const conflicts: PlannerConflict[] = [];

  // Conflict: a cycle short-circuits CPM, exactly like the backend.
  if (topoOrder.length !== tasksMap.size) {
    const cycleIds = [...inDegree.entries()]
      .filter(([, degree]) => degree > 0)
      .map(([id]) => id);
    const cycleSet = new Set(cycleIds);
    conflicts.push({
      id: 'conflict-cycle',
      type: 'cycle',
      severity: 'critical',
      task_ids: cycleIds,
      message: `Циклическая зависимость между задачами: ${cycleIds.join(', ')}`,
    });
    return {
      scheduled: taskList.map(task => ({
        ...task,
        start_day: 0,
        end_day: task.duration_days,
        slack_days: 0,
        is_critical: false,
        has_conflict: cycleSet.has(task.id),
      })),
      edges: dependencies.map(dep => ({
        ...dep,
        is_critical: false,
        has_conflict: cycleSet.has(dep.from_task_id) && cycleSet.has(dep.to_task_id),
      })),
      critical_path: [],
      total_duration_days: 0,
      conflicts,
    };
  }

  const es = new Map<string, number>();
  const ef = new Map<string, number>();
  for (const taskId of topoOrder) {
    const task = tasksMap.get(taskId) as PlannerTask;
    let start = 0;
    for (const dep of incoming.get(taskId) ?? []) {
      const baseTime = dep.relation === 'finish_to_start'
        ? (ef.get(dep.from_task_id) as number)
        : (es.get(dep.from_task_id) as number);
      const rawStart = baseTime + dep.lag_days;
      const candidate = Math.max(0, rawStart);
      if (rawStart < 0) {
        conflicts.push({
          id: `conflict-gap-${dep.id}`,
          type: 'negative_gap',
          severity: 'warning',
          task_ids: [dep.from_task_id, taskId],
          message: `Отрицательный сдвиг уводит старт '${task.title}' раньше начала проекта`,
        });
      }
      start = Math.max(start, candidate);
    }
    es.set(taskId, start);
    ef.set(taskId, start + task.duration_days);
  }

  const totalDuration = Math.max(0, ...ef.values());

  // Conflict: negative-lag dependency produces an actual calendar overlap.
  for (const dep of dependencies) {
    if (dep.lag_days >= 0) continue;

    const predecessor = tasksMap.get(dep.from_task_id) as PlannerTask;
    const successor = tasksMap.get(dep.to_task_id) as PlannerTask;
    const anchor = dep.relation === 'finish_to_start'
      ? (ef.get(dep.from_task_id) as number)
      : (es.get(dep.from_task_id) as number);

    // Such lags belong to negative_gap, not to an overlap inside the plan.
    if (anchor + dep.lag_days < 0) continue;

    const toStart = es.get(dep.to_task_id) as number;
    let overlaps: boolean;
    let boundary: string;
    if (dep.relation === 'finish_to_start') {
      overlaps = toStart < (ef.get(dep.from_task_id) as number);
      boundary = `завершения '${predecessor.title}' (день ${ef.get(dep.from_task_id)})`;
    } else {
      overlaps = toStart < (es.get(dep.from_task_id) as number);
      boundary = `старта '${predecessor.title}' (день ${es.get(dep.from_task_id)})`;
    }

    if (overlaps) {
      conflicts.push({
        id: `conflict-overlap-${dep.id}`,
        type: 'dependency_overlap',
        severity: 'critical',
        task_ids: [dep.from_task_id, dep.to_task_id],
        message:
          `Накладка по зависимости ${dep.id} (лаг ${dep.lag_days} дн.): ` +
          `'${successor.title}' начинается в день ${toStart} раньше ${boundary}`,
      });
    }
  }

  // Backward pass: late start / late finish.
  const ls = new Map<string, number>();
  const lf = new Map<string, number>();
  for (let index = topoOrder.length - 1; index >= 0; index -= 1) {
    const taskId = topoOrder[index];
    const task = tasksMap.get(taskId) as PlannerTask;
    let finish = totalDuration;
    for (const dep of outgoing.get(taskId) ?? []) {
      const successorStart = ls.get(dep.to_task_id) as number;
      if (dep.relation === 'finish_to_start') {
        finish = Math.min(finish, successorStart - dep.lag_days);
      } else {
        finish = Math.min(finish, successorStart - dep.lag_days + task.duration_days);
      }
    }
    lf.set(taskId, finish);
    ls.set(taskId, finish - task.duration_days);
  }

  const criticalPath = topoOrder.filter(taskId => es.get(taskId) === ls.get(taskId));
  const criticalSet = new Set(criticalPath);

  // Conflict: project deadline overrun.
  if (plan.target_deadline_day !== null && plan.target_deadline_day !== undefined
    && totalDuration > plan.target_deadline_day) {
    const overrun = totalDuration - plan.target_deadline_day;
    conflicts.push({
      id: 'conflict-deadline',
      type: 'deadline_overrun',
      severity: 'critical',
      task_ids: [...criticalPath],
      message:
        `Срыв дедлайна на ${overrun} дн. ` +
        `(расчётный срок ${totalDuration} дн. при лимите ${plan.target_deadline_day} дн.)`,
    });
  }

  // Conflict: a task misses its own deadline.
  for (const taskId of topoOrder) {
    const task = tasksMap.get(taskId) as PlannerTask;
    if (task.deadline_day === undefined) continue;
    const endDay = ef.get(taskId) as number;
    if (endDay > task.deadline_day) {
      const overrun = endDay - task.deadline_day;
      conflicts.push({
        id: `conflict-task-deadline-${taskId}`,
        type: 'deadline_overrun',
        severity: 'critical',
        task_ids: [taskId],
        message:
          `Задача '${task.title}' завершается в день ${endDay}, ` +
          `позже личного дедлайна ${task.deadline_day} дн. (просрочка ${overrun} дн.)`,
      });
    }
  }

  // Conflict: same assignee is busy with overlapping tasks.
  const byAssignee = new Map<string, string[]>();
  for (const taskId of topoOrder) {
    const task = tasksMap.get(taskId) as PlannerTask;
    pushTo(byAssignee, task.assignee, taskId);
  }
  for (const [assignee, taskIds] of byAssignee) {
    if (assignee.toLowerCase() === 'unassigned') continue;
    for (let first = 0; first < taskIds.length; first += 1) {
      for (let second = first + 1; second < taskIds.length; second += 1) {
        const t1 = taskIds[first];
        const t2 = taskIds[second];
        if (Math.max(es.get(t1) as number, es.get(t2) as number)
          < Math.min(ef.get(t1) as number, ef.get(t2) as number)) {
          conflicts.push({
            id: `conflict-overload-${t1}-${t2}`,
            type: 'assignee_overload',
            severity: 'warning',
            task_ids: [t1, t2],
            message:
              `Перегрузка исполнителя ${assignee}: пересекаются ` +
              `'${(tasksMap.get(t1) as PlannerTask).title}' и ` +
              `'${(tasksMap.get(t2) as PlannerTask).title}'`,
          });
        }
      }
    }
  }

  const conflictTaskIds = new Set(conflicts.flatMap(conflict => conflict.task_ids));
  const scheduled = topoOrder.map(taskId => {
    const task = tasksMap.get(taskId) as PlannerTask;
    return {
      ...task,
      start_day: es.get(taskId) as number,
      end_day: ef.get(taskId) as number,
      slack_days: (ls.get(taskId) as number) - (es.get(taskId) as number),
      is_critical: criticalSet.has(taskId),
      has_conflict: conflictTaskIds.has(taskId),
    };
  });

  const edges = dependencies.map(dep => ({
    ...dep,
    is_critical: criticalSet.has(dep.from_task_id) && criticalSet.has(dep.to_task_id),
    has_conflict: conflictTaskIds.has(dep.from_task_id) && conflictTaskIds.has(dep.to_task_id),
  }));

  return {
    scheduled,
    edges,
    critical_path: criticalPath,
    total_duration_days: totalDuration,
    conflicts,
  };
}

function clonePlan(plan: PlannerPlan): PlannerPlan {
  return {
    ...plan,
    tasks: (plan.tasks ?? []).map(task => ({ ...task })),
    dependencies: (plan.dependencies ?? []).map(dep => ({ ...dep })),
  };
}

function requireIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new Error(`Некорректный идентификатор ${label}: ${String(value)}`);
  }
  return value;
}

function requireTitle(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Поле ${label} должно быть строкой`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new Error(`Поле ${label} должно содержать от 1 до 200 символов`);
  }
  return trimmed;
}

function optionalDay(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Поле ${label} должно быть целым неотрицательным числом`);
  }
  return value;
}

function optionalCoordinate(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10000) {
    throw new Error(`Координата ${label} должна быть числом от 0 до 10000`);
  }
  return value;
}

function validateTask(task: PlannerTask, context: string): PlannerTask {
  const id = requireIdentifier(task.id, `${context}.id`);
  const title = requireTitle(task.title, `${context}.title`);
  const rawAssignee = typeof task.assignee === 'string' ? task.assignee.trim() : '';
  if (rawAssignee.length > 200) {
    throw new Error(`Поле ${context}.assignee должно содержать не более 200 символов`);
  }
  const duration = task.duration_days;
  if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 || duration > 365) {
    throw new Error(`Длительность задачи ${id} должна быть целым числом от 1 до 365`);
  }

  const startDay = optionalDay(task.start_day, `${context}.start_day`);
  const endDay = optionalDay(task.end_day, `${context}.end_day`);
  const deadlineDay = optionalDay(task.deadline_day, `${context}.deadline_day`);
  const x = optionalCoordinate(task.x, `${context}.x`);
  const y = optionalCoordinate(task.y, `${context}.y`);

  if (startDay !== undefined && endDay !== undefined && endDay < startDay) {
    throw new Error('end_day не может быть меньше start_day');
  }
  if (startDay !== undefined && deadlineDay !== undefined && deadlineDay < startDay) {
    throw new Error('deadline_day не может быть меньше start_day');
  }

  const result: PlannerTask = {
    id,
    title,
    assignee: rawAssignee || UNASSIGNED,
    duration_days: duration,
  };
  if (startDay !== undefined) result.start_day = startDay;
  if (endDay !== undefined) result.end_day = endDay;
  if (deadlineDay !== undefined) result.deadline_day = deadlineDay;
  if (x !== undefined) result.x = x;
  if (y !== undefined) result.y = y;
  return result;
}

function validateDependency(dependency: PlannerDependency): PlannerDependency {
  const id = requireIdentifier(dependency.id, 'dependency.id');
  const fromTaskId = requireIdentifier(dependency.from_task_id, 'dependency.from_task_id');
  const toTaskId = requireIdentifier(dependency.to_task_id, 'dependency.to_task_id');
  if (fromTaskId === toTaskId) {
    throw new Error('Задача не может зависеть сама от себя');
  }
  const relation = dependency.relation ?? 'finish_to_start';
  if (relation !== 'finish_to_start' && relation !== 'start_to_start') {
    throw new Error(`Неизвестный тип зависимости: ${String(relation)}`);
  }
  const lagDays = dependency.lag_days ?? 0;
  if (typeof lagDays !== 'number' || !Number.isInteger(lagDays) || lagDays < -30 || lagDays > 90) {
    throw new Error('lag_days должен быть целым числом от -30 до 90');
  }
  return {
    id,
    from_task_id: fromTaskId,
    to_task_id: toTaskId,
    relation,
    lag_days: lagDays,
  };
}

/**
 * Applies a single backend-compatible operation and returns a new plan.
 * The original plan (and all nested tasks/dependencies) is left untouched.
 */
export function applyOperation(plan: PlannerPlan, operation: PlannerOperation): PlannerPlan {
  const next = clonePlan(plan);

  switch (operation.action) {
    case 'add_task': {
      const task = validateTask(operation.task, 'task');
      if (next.tasks.some(existing => existing.id === task.id)) {
        throw new Error(`ID ${task.id} уже используется`);
      }
      next.tasks.push(task);
      return next;
    }
    case 'update_task': {
      const patch = operation.task;
      const id = requireIdentifier(patch.id, 'task.id');
      const index = next.tasks.findIndex(task => task.id === id);
      if (index === -1) throw new Error(`Неизвестная задача ${id}`);

      const merged = { ...next.tasks[index] };
      const fields: (keyof PlannerTask)[] = [
        'title', 'assignee', 'duration_days', 'start_day', 'end_day', 'deadline_day', 'x', 'y',
      ];
      for (const field of fields) {
        if (Object.prototype.hasOwnProperty.call(patch, field)) {
          (merged as Record<string, unknown>)[field] = patch[field];
        }
      }
      next.tasks[index] = validateTask(merged, `task ${id}`);
      return next;
    }
    case 'add_dependency': {
      const dependency = validateDependency(operation.dependency);
      if (!next.tasks.some(task => task.id === dependency.from_task_id)
        || !next.tasks.some(task => task.id === dependency.to_task_id)) {
        throw new Error(`Зависимость ${dependency.id} ссылается на неизвестную задачу`);
      }
      if (next.dependencies.some(existing => existing.id === dependency.id)) {
        throw new Error(`ID ${dependency.id} уже используется`);
      }
      if (next.dependencies.some(existing =>
        existing.from_task_id === dependency.from_task_id
        && existing.to_task_id === dependency.to_task_id)) {
        throw new Error(
          `Зависимость между ${dependency.from_task_id} и ${dependency.to_task_id} уже существует`,
        );
      }
      next.dependencies.push(dependency);
      return next;
    }
    case 'remove_dependency': {
      const dependencyId = requireIdentifier(operation.dependency_id, 'dependency_id');
      if (!next.dependencies.some(dep => dep.id === dependencyId)) {
        throw new Error(`Неизвестная зависимость ${dependencyId}`);
      }
      next.dependencies = next.dependencies.filter(dep => dep.id !== dependencyId);
      return next;
    }
    case 'set_deadline': {
      const deadline = operation.target_deadline_day;
      if (deadline !== null && (typeof deadline !== 'number'
        || !Number.isInteger(deadline) || deadline < 1 || deadline > 3650)) {
        throw new Error('target_deadline_day должен быть целым числом от 1 до 3650');
      }
      next.target_deadline_day = deadline;
      return next;
    }
    case 'delete_task': {
      const taskId = requireIdentifier(operation.task_id, 'task_id');
      if (!next.tasks.some(task => task.id === taskId)) {
        throw new Error(`Неизвестная задача ${taskId}`);
      }
      next.tasks = next.tasks.filter(task => task.id !== taskId);
      next.dependencies = next.dependencies.filter(dep =>
        dep.from_task_id !== taskId && dep.to_task_id !== taskId);
      return next;
    }
    case 'bulk_shift_durations': {
      const taskIds = operation.task_ids ?? [];
      // The backend requires two selected tasks for its bulk action. The client
      // engine also accepts a single task so a timeline drag can reuse it.
      if (taskIds.length < 1 || taskIds.length > 80) {
        throw new Error('Массовый сдвиг требует от 1 до 80 задач');
      }
      const uniqueIds = new Set(taskIds);
      if (uniqueIds.size !== taskIds.length) {
        throw new Error('Массовый сдвиг требует уникальные ID задач');
      }
      const delta = operation.delta_days;
      if (typeof delta !== 'number' || !Number.isInteger(delta) || delta < -60 || delta > 180) {
        throw new Error('delta_days должен быть целым числом от -60 до 180');
      }
      const knownIds = new Set(next.tasks.map(task => task.id));
      if (taskIds.some(taskId => !knownIds.has(taskId))) {
        throw new Error('Неизвестный ID задачи в массовом сдвиге');
      }
      for (const task of next.tasks) {
        if (!uniqueIds.has(task.id)) continue;
        const shifted = task.duration_days + delta;
        if (shifted < 1 || shifted > 365) {
          throw new Error(`Итоговая длительность задачи ${task.id} выходит за границы 1..365`);
        }
        task.duration_days = shifted;
      }
      return next;
    }
    case 'export':
      return next;
    default:
      throw new Error('Операция не изменяет план');
  }
}

/** Conflicts that reference the given task. */
export function findConflictsForTask(
  assessment: PlannerAssessment,
  taskId: string,
): PlannerConflict[] {
  return assessment.conflicts.filter(conflict => conflict.task_ids.includes(taskId));
}

/** True when the plan contains at least one critical-severity conflict. */
export function hasCriticalConflict(assessment: PlannerAssessment): boolean {
  return assessment.conflicts.some(conflict => conflict.severity === 'critical');
}

/** Props for the Schema Renderer `graph` primitive. */
export function buildGraph(assessment: PlannerAssessment): PlannerGraph {
  return {
    title: 'Граф зависимостей',
    nodes: assessment.scheduled.map(item => {
      const node: PlannerGraphNode = {
        id: item.id,
        label: item.title,
        critical: item.is_critical,
        conflict: item.has_conflict,
      };
      if (typeof item.x === 'number') node.x = item.x;
      if (typeof item.y === 'number') node.y = item.y;
      return node;
    }),
    edges: assessment.edges.map(edge => ({
      from: edge.from_task_id,
      to: edge.to_task_id,
      label: edge.relation,
    })),
  };
}

function timelineText(item: ScheduledTask): string {
  const markers: string[] = [];
  if (item.is_critical) markers.push('критическая');
  if (item.has_conflict) markers.push('конфликт');
  return markers.length > 0 ? `${item.title} [${markers.join(', ')}]` : item.title;
}

/** Props for the Schema Renderer `timeline` primitive. */
export function buildTimeline(assessment: PlannerAssessment): PlannerTimeline {
  return {
    items: assessment.scheduled.map(item => ({
      date: `День ${item.start_day}–${item.end_day}`,
      text: timelineText(item),
    })),
  };
}

/** Props for the Schema Renderer `table` primitive. */
export function buildTaskTable(assessment: PlannerAssessment): PlannerTable {
  return {
    columns: [...PLANNER_TABLE_COLUMNS],
    rows: assessment.scheduled.map(item => [
      item.id,
      item.title,
      item.assignee,
      String(item.start_day),
      String(item.end_day),
      String(item.slack_days),
      item.is_critical ? 'Да' : 'Нет',
    ]),
  };
}
