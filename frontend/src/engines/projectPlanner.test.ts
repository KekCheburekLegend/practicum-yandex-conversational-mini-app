import { describe, expect, it } from 'vitest';

import { inspectSchema } from '../renderer/schema';
import {
  PLANNER_TABLE_COLUMNS,
  applyOperation,
  assessPlan,
  buildGraph,
  buildTaskTable,
  buildTimeline,
  findConflictsForTask,
  hasCriticalConflict,
  type PlannerAssessment,
  type PlannerPlan,
  type PlannerTask,
} from './projectPlanner';

const WEB_RELEASE: PlannerPlan = {
  title: 'Запуск веб-платформы v2.0',
  target_deadline_day: 10,
  tasks: [
    {
      id: 't1',
      title: 'Проектирование REST API и схемы БД',
      assignee: 'Backend',
      duration_days: 3,
    },
    {
      id: 't2',
      title: 'Реализация авторизации и платёжного шлюза',
      assignee: 'Backend',
      duration_days: 6,
    },
    {
      id: 't3',
      title: 'Настройка фоновых воркеров и очередей',
      assignee: 'Backend',
      duration_days: 4,
    },
    {
      id: 't4',
      title: 'Разработка личного кабинета на React + TypeScript',
      assignee: 'Frontend',
      duration_days: 5,
    },
    {
      id: 't5',
      title: 'E2E тестирование и релиз веб-приложения',
      assignee: 'QA',
      duration_days: 3,
    },
  ],
  dependencies: [
    { id: 'd1', from_task_id: 't1', to_task_id: 't2', relation: 'finish_to_start', lag_days: 0 },
    { id: 'd2', from_task_id: 't1', to_task_id: 't3', relation: 'finish_to_start', lag_days: 0 },
    { id: 'd3', from_task_id: 't1', to_task_id: 't4', relation: 'finish_to_start', lag_days: -4 },
    { id: 'd4', from_task_id: 't2', to_task_id: 't5', relation: 'finish_to_start', lag_days: 0 },
    { id: 'd5', from_task_id: 't4', to_task_id: 't5', relation: 'finish_to_start', lag_days: 0 },
  ],
};

function cleanPlan(): PlannerPlan {
  return {
    title: 'Чистый спринт',
    target_deadline_day: 8,
    tasks: [
      { id: 'a', title: 'Discovery', assignee: 'Analyst', duration_days: 3 },
      { id: 'b', title: 'API', assignee: 'Backend', duration_days: 2 },
      { id: 'c', title: 'UI', assignee: 'Frontend', duration_days: 4 },
      { id: 'd', title: 'Release', assignee: 'QA', duration_days: 1 },
    ],
    dependencies: [
      { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
      { id: 'bd', from_task_id: 'b', to_task_id: 'd', relation: 'finish_to_start', lag_days: 0 },
      { id: 'ac', from_task_id: 'a', to_task_id: 'c', relation: 'finish_to_start', lag_days: 0 },
      { id: 'cd', from_task_id: 'c', to_task_id: 'd', relation: 'finish_to_start', lag_days: 0 },
    ],
  };
}

function byId(assessment: PlannerAssessment): Record<string, PlannerAssessment['scheduled'][number]> {
  return Object.fromEntries(assessment.scheduled.map(item => [item.id, item]));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

describe('project planner CPM assessment', () => {
  it('matches the web-release fixture schedule and conflict set', () => {
    const assessment = assessPlan(WEB_RELEASE);
    const scheduled = byId(assessment);

    expect(assessment.total_duration_days).toBe(12);
    expect(assessment.critical_path).toEqual(['t1', 't2', 't5']);
    expect([scheduled.t1.start_day, scheduled.t1.end_day]).toEqual([0, 3]);
    expect([scheduled.t2.start_day, scheduled.t2.end_day]).toEqual([3, 9]);
    expect([scheduled.t3.start_day, scheduled.t3.end_day]).toEqual([3, 7]);
    expect([scheduled.t4.start_day, scheduled.t4.end_day]).toEqual([0, 5]);
    expect([scheduled.t5.start_day, scheduled.t5.end_day]).toEqual([9, 12]);
    expect(scheduled.t3.slack_days).toBe(5);
    expect(scheduled.t4.slack_days).toBe(4);
    expect(scheduled.t1.is_critical).toBe(true);
    expect(scheduled.t3.is_critical).toBe(false);
    expect(Object.values(scheduled).every(item => item.has_conflict)).toBe(true);
    expect(assessment.edges).toHaveLength(5);
  });

  it('reports negative gap, deadline overrun and assignee overload for web-release', () => {
    const assessment = assessPlan(WEB_RELEASE);

    expect(assessment.conflicts.map(conflict => conflict.type)).toEqual([
      'negative_gap',
      'deadline_overrun',
      'assignee_overload',
    ]);
    expect(assessment.conflicts.some(conflict => conflict.type === 'dependency_overlap')).toBe(false);

    const gap = assessment.conflicts[0];
    expect(gap.id).toBe('conflict-gap-d3');
    expect(gap.severity).toBe('warning');
    expect(gap.task_ids).toEqual(['t1', 't4']);

    const deadline = assessment.conflicts[1];
    expect(deadline.id).toBe('conflict-deadline');
    expect(deadline.severity).toBe('critical');
    expect(deadline.task_ids).toEqual(['t1', 't2', 't5']);
    expect(deadline.message).toContain('2 дн.');

    const overload = assessment.conflicts[2];
    expect(overload.id).toBe('conflict-overload-t2-t3');
    expect(overload.severity).toBe('warning');
    expect(overload.task_ids).toEqual(['t2', 't3']);
  });

  it('keeps a clean plan conflict-free and treats an exactly met deadline as valid', () => {
    const assessment = assessPlan(cleanPlan());
    const scheduled = byId(assessment);

    expect(assessment.conflicts).toEqual([]);
    expect(assessment.total_duration_days).toBe(8);
    expect(assessment.critical_path).toEqual(['a', 'c', 'd']);
    expect(scheduled.b.slack_days).toBe(2);
    expect([scheduled.d.start_day, scheduled.d.end_day]).toEqual([7, 8]);
    expect(hasCriticalConflict(assessment)).toBe(false);
  });

  it('handles an empty plan', () => {
    const assessment = assessPlan({ title: 'Empty', tasks: [], dependencies: [] });

    expect(assessment.scheduled).toEqual([]);
    expect(assessment.edges).toEqual([]);
    expect(assessment.critical_path).toEqual([]);
    expect(assessment.total_duration_days).toBe(0);
    expect(assessment.conflicts).toEqual([]);
  });

  it('schedules a single task and preserves optional graph coordinates', () => {
    const assessment = assessPlan({
      title: 'Single',
      target_deadline_day: 4,
      tasks: [{ id: 'solo', title: 'Only task', assignee: 'Solo', duration_days: 4, x: 120, y: 340 }],
      dependencies: [],
    });

    expect(assessment.conflicts).toEqual([]);
    expect(assessment.total_duration_days).toBe(4);
    expect(assessment.critical_path).toEqual(['solo']);
    expect(assessment.scheduled[0]).toMatchObject({
      start_day: 0,
      end_day: 4,
      slack_days: 0,
      is_critical: true,
      has_conflict: false,
    });
    expect(buildGraph(assessment).nodes[0]).toMatchObject({ id: 'solo', x: 120, y: 340 });
  });

  it('short-circuits a cycle with only the cycle conflict', () => {
    const assessment = assessPlan({
      title: 'Cycle',
      target_deadline_day: 1,
      tasks: [
        { id: 'c1', title: 'One', assignee: 'A', duration_days: 2 },
        { id: 'c2', title: 'Two', assignee: 'B', duration_days: 3 },
      ],
      dependencies: [
        { id: 'c12', from_task_id: 'c1', to_task_id: 'c2', relation: 'finish_to_start', lag_days: 0 },
        { id: 'c21', from_task_id: 'c2', to_task_id: 'c1', relation: 'finish_to_start', lag_days: 0 },
      ],
    });

    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      id: 'conflict-cycle',
      type: 'cycle',
      severity: 'critical',
      task_ids: ['c1', 'c2'],
    });
    expect(assessment.critical_path).toEqual([]);
    expect(assessment.total_duration_days).toBe(0);
    expect(assessment.scheduled.map(item => [item.id, item.start_day, item.end_day])).toEqual([
      ['c1', 0, 2],
      ['c2', 0, 3],
    ]);
    expect(assessment.scheduled.every(item => item.has_conflict && !item.is_critical)).toBe(true);
  });

  it('reports a deadline overrun against the critical path', () => {
    const assessment = assessPlan({
      title: 'Late',
      target_deadline_day: 7,
      tasks: [
        { id: 'a', title: 'Build', assignee: 'A', duration_days: 5 },
        { id: 'b', title: 'Ship', assignee: 'B', duration_days: 3 },
      ],
      dependencies: [
        { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
      ],
    });

    expect(assessment.total_duration_days).toBe(8);
    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      type: 'deadline_overrun',
      severity: 'critical',
      task_ids: ['a', 'b'],
    });
    expect(assessment.conflicts[0].message).toContain('Срыв дедлайна на 1 дн.');
    expect(hasCriticalConflict(assessment)).toBe(true);
  });

  it('reports a task-level deadline overrun independently of the project deadline', () => {
    const assessment = assessPlan({
      title: 'Task deadline',
      tasks: [
        { id: 'a', title: 'Long task', assignee: 'A', duration_days: 4, deadline_day: 3 },
      ],
      dependencies: [],
    });

    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      id: 'conflict-task-deadline-a',
      type: 'deadline_overrun',
      severity: 'critical',
      task_ids: ['a'],
    });
    expect(assessment.conflicts[0].message).toContain('личного дедлайна 3 дн.');

    const onTime = assessPlan({
      title: 'On time',
      tasks: [
        { id: 'a', title: 'Fits', assignee: 'A', duration_days: 3, deadline_day: 3 },
      ],
      dependencies: [],
    });
    expect(onTime.conflicts).toEqual([]);
  });

  it('reports overlapping tasks for the same assignee', () => {
    const assessment = assessPlan({
      title: 'Overload',
      tasks: [
        { id: 'a', title: 'First', assignee: 'Backend', duration_days: 3 },
        { id: 'b', title: 'Second', assignee: 'Backend', duration_days: 2 },
      ],
      dependencies: [],
    });

    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      id: 'conflict-overload-a-b',
      type: 'assignee_overload',
      severity: 'warning',
      task_ids: ['a', 'b'],
    });
    expect(hasCriticalConflict(assessment)).toBe(false);
  });

  it('does not treat Unassigned or missing assignees as an overload', () => {
    const missingAssignee = { id: 'b', title: 'B', duration_days: 2 } as unknown as PlannerTask;
    const assessment = assessPlan({
      title: 'No assignee',
      tasks: [
        { id: 'a', title: 'A', assignee: '', duration_days: 2 },
        missingAssignee,
      ],
      dependencies: [],
    });

    expect(assessment.conflicts).toEqual([]);
    expect(assessment.scheduled.map(item => item.assignee)).toEqual(['Unassigned', 'Unassigned']);
  });

  it('detects a finish-to-start overlap caused by a negative lag', () => {
    const assessment = assessPlan({
      title: 'FS overlap',
      tasks: [
        { id: 'api', title: 'API', assignee: 'A', duration_days: 5 },
        { id: 'ui', title: 'UI', assignee: 'B', duration_days: 3 },
      ],
      dependencies: [
        { id: 'api-ui', from_task_id: 'api', to_task_id: 'ui', relation: 'finish_to_start', lag_days: -2 },
      ],
    });

    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      id: 'conflict-overlap-api-ui',
      type: 'dependency_overlap',
      severity: 'critical',
      task_ids: ['api', 'ui'],
    });
    expect(assessment.conflicts[0].message).toContain('лаг -2 дн.');
    expect(assessment.conflicts[0].message).toContain('завершения');
    expect([byId(assessment).ui.start_day, byId(assessment).ui.end_day]).toEqual([3, 6]);
  });

  it('does not create a false overlap for a positive lag', () => {
    const assessment = assessPlan({
      title: 'Positive lag',
      tasks: [
        { id: 'a', title: 'A', assignee: 'A', duration_days: 2 },
        { id: 'b', title: 'B', assignee: 'B', duration_days: 2 },
      ],
      dependencies: [
        { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 2 },
      ],
    });

    expect(assessment.conflicts).toEqual([]);
    expect([byId(assessment).b.start_day, byId(assessment).b.end_day]).toEqual([4, 6]);
    expect(assessment.total_duration_days).toBe(6);
  });

  it('classifies a negative lag that is clamped at day zero as negative_gap only', () => {
    const assessment = assessPlan({
      title: 'Clamped lag',
      tasks: [
        { id: 'a', title: 'A', assignee: 'A', duration_days: 2 },
        { id: 'b', title: 'B', assignee: 'B', duration_days: 2 },
      ],
      dependencies: [
        { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: -5 },
      ],
    });

    expect(assessment.conflicts.map(conflict => conflict.type)).toEqual(['negative_gap']);
    expect(assessment.conflicts[0].severity).toBe('warning');
    expect(assessment.scheduled.find(item => item.id === 'b')?.start_day).toBe(0);
  });

  it('detects a start-to-start overlap caused by a negative lag', () => {
    const assessment = assessPlan({
      title: 'SS overlap',
      tasks: [
        { id: 'bootstrap', title: 'Bootstrap', assignee: 'A', duration_days: 3 },
        { id: 'main', title: 'Main', assignee: 'B', duration_days: 4 },
        { id: 'helper', title: 'Helper', assignee: 'C', duration_days: 2 },
      ],
      dependencies: [
        { id: 'boot-main', from_task_id: 'bootstrap', to_task_id: 'main', relation: 'finish_to_start', lag_days: 0 },
        { id: 'main-helper', from_task_id: 'main', to_task_id: 'helper', relation: 'start_to_start', lag_days: -1 },
      ],
    });

    expect(assessment.conflicts).toHaveLength(1);
    expect(assessment.conflicts[0]).toMatchObject({
      type: 'dependency_overlap',
      task_ids: ['main', 'helper'],
    });
    expect(assessment.conflicts[0].message).toContain('старта');
    expect(assessment.scheduled.find(item => item.id === 'helper')?.start_day).toBe(2);
  });

  it('handles duplicate dependency edges without crashing', () => {
    const assessment = assessPlan({
      title: 'Duplicate edges',
      tasks: [
        { id: 'a', title: 'A', assignee: 'A', duration_days: 2 },
        { id: 'b', title: 'B', assignee: 'B', duration_days: 2 },
      ],
      dependencies: [
        { id: 'e1', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
        { id: 'e2', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
      ],
    });

    expect(assessment.total_duration_days).toBe(4);
    expect(assessment.critical_path).toEqual(['a', 'b']);
    expect(assessment.conflicts).toEqual([]);
    expect(assessment.edges).toHaveLength(2);
    expect(buildGraph(assessment).edges).toHaveLength(2);
  });

  it('handles zero-duration tasks', () => {
    const assessment = assessPlan({
      title: 'Zero durations',
      tasks: [
        { id: 'a', title: 'A', assignee: 'A', duration_days: 0 },
        { id: 'b', title: 'B', assignee: 'B', duration_days: 0 },
      ],
      dependencies: [
        { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: 0 },
      ],
    });

    expect(assessment.total_duration_days).toBe(0);
    expect(assessment.critical_path).toEqual(['a', 'b']);
    expect(assessment.conflicts).toEqual([]);
    expect(assessment.scheduled.every(item => item.start_day === 0 && item.end_day === 0)).toBe(true);
    expect(buildTimeline(assessment).items[0].date).toBe('День 0–0');
  });
});

describe('project planner operations', () => {
  it('bulk-shifts durations and recalculates dates, critical path and conflicts', () => {
    const original = cleanPlan();
    const snapshot = JSON.stringify(original);

    const updated = applyOperation(original, {
      action: 'bulk_shift_durations',
      task_ids: ['b', 'd'],
      delta_days: 5,
    });
    const assessment = assessPlan(updated);
    const scheduled = byId(assessment);

    expect(updated).not.toBe(original);
    expect(assessment.total_duration_days).toBe(16);
    expect(assessment.critical_path).toEqual(['a', 'b', 'd']);
    expect([scheduled.b.start_day, scheduled.b.end_day]).toEqual([3, 10]);
    expect([scheduled.d.start_day, scheduled.d.end_day]).toEqual([10, 16]);
    expect(assessment.conflicts.map(conflict => conflict.type)).toEqual(['deadline_overrun']);
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(original.tasks.find(task => task.id === 'b')?.duration_days).toBe(2);
  });

  it('updates task title, assignee and duration and recalculates the schedule', () => {
    const original = cleanPlan();
    const updated = applyOperation(original, {
      action: 'update_task',
      task: { id: 'c', title: 'UI v2', assignee: 'Design', duration_days: 8 },
    });
    const assessment = assessPlan(updated);
    const scheduled = byId(assessment);

    expect(assessment.total_duration_days).toBe(12);
    expect(assessment.critical_path).toEqual(['a', 'c', 'd']);
    expect(scheduled.c).toMatchObject({
      title: 'UI v2',
      assignee: 'Design',
      duration_days: 8,
      start_day: 3,
      end_day: 11,
    });
    expect(assessment.conflicts.map(conflict => conflict.type)).toEqual(['deadline_overrun']);
    expect(original.tasks.find(task => task.id === 'c')?.duration_days).toBe(4);
  });

  it('deletes a task together with its dependencies', () => {
    const original = cleanPlan();
    const updated = applyOperation(original, { action: 'delete_task', task_id: 'b' });
    const assessment = assessPlan(updated);

    expect(updated.tasks.map(task => task.id)).toEqual(['a', 'c', 'd']);
    expect(updated.dependencies.map(dep => dep.id)).toEqual(['ac', 'cd']);
    expect(assessment.total_duration_days).toBe(8);
    expect(assessment.critical_path).toEqual(['a', 'c', 'd']);
    expect(original.tasks).toHaveLength(4);
  });

  it('adds a task, adds a dependency and removes the dependency again', () => {
    const withTask = applyOperation(cleanPlan(), {
      action: 'add_task',
      task: { id: 'e', title: 'Docs', assignee: 'Writer', duration_days: 2 },
    });
    expect(withTask.tasks).toHaveLength(5);
    expect(byId(assessPlan(withTask)).e.start_day).toBe(0);

    const withDependency = applyOperation(withTask, {
      action: 'add_dependency',
      dependency: { id: 'de', from_task_id: 'd', to_task_id: 'e', relation: 'finish_to_start', lag_days: 0 },
    });
    const scheduled = byId(assessPlan(withDependency));
    expect(assessPlan(withDependency).total_duration_days).toBe(10);
    expect([scheduled.e.start_day, scheduled.e.end_day]).toEqual([8, 10]);

    const withoutDependency = applyOperation(withDependency, {
      action: 'remove_dependency',
      dependency_id: 'de',
    });
    expect(withoutDependency.dependencies.map(dep => dep.id)).toEqual(['ab', 'bd', 'ac', 'cd']);
    expect(byId(assessPlan(withoutDependency)).e.start_day).toBe(0);
  });

  it('lets a new dependency create a cycle that assessment reports safely', () => {
    const cyclic = applyOperation(cleanPlan(), {
      action: 'add_dependency',
      dependency: { id: 'da', from_task_id: 'd', to_task_id: 'a', relation: 'finish_to_start', lag_days: 0 },
    });
    const assessment = assessPlan(cyclic);

    expect(assessment.conflicts.map(conflict => conflict.type)).toEqual(['cycle']);
    expect(assessment.critical_path).toEqual([]);
    expect(assessment.scheduled).toHaveLength(4);
  });

  it('sets and clears the project deadline', () => {
    const late = applyOperation(cleanPlan(), { action: 'set_deadline', target_deadline_day: 5 });
    expect(assessPlan(late).conflicts.map(conflict => conflict.type)).toEqual(['deadline_overrun']);

    const relaxed = applyOperation(late, { action: 'set_deadline', target_deadline_day: null });
    expect(assessPlan(relaxed).conflicts).toEqual([]);
  });
});

describe('project planner renderer helpers', () => {
  it('produces graph, timeline and table props accepted by the schema renderer', () => {
    const assessment = assessPlan(WEB_RELEASE);
    const graph = buildGraph(assessment);
    const timeline = buildTimeline(assessment);
    const table = buildTaskTable(assessment);

    expect(graph.title).toBe('Граф зависимостей');
    expect(graph.nodes.map(node => node.id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(graph.edges).toHaveLength(5);
    expect(graph.edges[2]).toEqual({ from: 't1', to: 't4', label: 'finish_to_start' });
    expect(graph.nodes[0]).toMatchObject({ critical: true, conflict: true });

    expect(timeline.items).toHaveLength(5);
    expect(timeline.items[4]).toEqual({
      date: 'День 9–12',
      text: 'E2E тестирование и релиз веб-приложения [критическая, конфликт]',
    });

    expect(table.columns).toEqual([...PLANNER_TABLE_COLUMNS]);
    expect(table.rows).toHaveLength(5);
    expect(table.rows.every(row => row.length === table.columns.length)).toBe(true);
    expect(table.rows[4]).toEqual(['t5', 'E2E тестирование и релиз веб-приложения', 'QA', '9', '12', '0', 'Да']);

    const schema = {
      schema_version: '1.0',
      app_id: 'project-planner',
      nodes: [
        { component_type: 'graph', props: graph },
        { component_type: 'timeline', props: timeline },
        { component_type: 'table', props: table },
      ],
    };
    expect(inspectSchema(schema)).toEqual({ valid: true, errors: [] });
  });

  it('finds conflicts for a task and reports critical conflicts', () => {
    const web = assessPlan(WEB_RELEASE);
    expect(findConflictsForTask(web, 't4').map(conflict => conflict.type)).toEqual(['negative_gap']);
    expect(findConflictsForTask(web, 't3').map(conflict => conflict.type)).toEqual(['assignee_overload']);
    expect(findConflictsForTask(web, 'unknown')).toEqual([]);
    expect(hasCriticalConflict(web)).toBe(true);
    expect(hasCriticalConflict(assessPlan(cleanPlan()))).toBe(false);
    expect(hasCriticalConflict(assessPlan({
      title: 'Warning only',
      tasks: [
        { id: 'a', title: 'A', assignee: 'A', duration_days: 2 },
        { id: 'b', title: 'B', assignee: 'B', duration_days: 2 },
      ],
      dependencies: [
        { id: 'ab', from_task_id: 'a', to_task_id: 'b', relation: 'finish_to_start', lag_days: -5 },
      ],
    }))).toBe(false);
  });

  it('does not mutate a deeply frozen plan', () => {
    const original = deepFreeze(cleanPlan());
    const snapshot = JSON.stringify(original);

    const assessment = assessPlan(original);
    expect(assessment.total_duration_days).toBe(8);

    const shifted = applyOperation(original, {
      action: 'bulk_shift_durations',
      task_ids: ['b', 'd'],
      delta_days: 3,
    });
    expect(shifted).not.toBe(original);
    expect(shifted.tasks.find(task => task.id === 'b')?.duration_days).toBe(5);
    expect(original.tasks.find(task => task.id === 'b')?.duration_days).toBe(2);
    expect(JSON.stringify(original)).toBe(snapshot);
  });
});
