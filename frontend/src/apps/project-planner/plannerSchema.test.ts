import { describe, expect, it } from 'vitest';

import cycleConflict from '../../../../fixtures/project-planner/cycle-conflict.json';
import deadlineConflict from '../../../../fixtures/project-planner/deadline-conflict.json';
import overlapConflict from '../../../../fixtures/project-planner/overlap-conflict.json';
import sprintClean from '../../../../fixtures/project-planner/sprint-clean.json';
import webRelease from '../../../../fixtures/project-planner/web-release.json';
import { assessPlan } from '../../engines/projectPlanner';
import { inspectSchema, type Node } from '../../renderer/schema';
import {
  PROJECT_PLANNER_FIXTURES,
  buildPlannerOperation,
  describePlannerOperation,
  isCriticalPlannerAction,
  nextTaskId,
  planFromPayload,
  summarizeHandoff,
} from './plannerActions';
import {
  PLANNER_FILTER_OPTIONS,
  buildPlannerPanelSchema,
  buildPlannerReportSchema,
  filterAssessment,
  planFilterFromValue,
  viewModeFromValue,
  type PlannerFilter,
  type PlannerPanel,
} from './plannerSchema';

const FIXTURES = {
  'web-release': webRelease,
  'sprint-clean': sprintClean,
  'deadline-conflict': deadlineConflict,
  'cycle-conflict': cycleConflict,
  'overlap-conflict': overlapConflict,
} as const;

const EXPECTED_CONFLICTS: Record<keyof typeof FIXTURES, string[]> = {
  'web-release': ['negative_gap', 'deadline_overrun', 'assignee_overload'],
  'sprint-clean': [],
  'deadline-conflict': ['deadline_overrun'],
  'cycle-conflict': ['cycle'],
  'overlap-conflict': ['dependency_overlap'],
};

function allNodes(nodes: readonly Node[], result: Node[] = []): Node[] {
  for (const node of nodes) {
    result.push(node);
    if ('nodes' in node) allNodes(node.nodes, result);
  }
  return result;
}

type TableNode = Extract<Node, { component_type: 'table' }>;
type FormNode = Extract<Node, { component_type: 'form' }>;

function schemaFor(
  fixture: keyof typeof FIXTURES,
  planFilter: PlannerFilter = 'Все',
) {
  const plan = planFromPayload(FIXTURES[fixture]);
  const assessment = assessPlan(plan);
  return {
    plan,
    assessment,
    schema: buildPlannerReportSchema(plan, assessment, 4, planFilter),
  };
}

const PANELS: PlannerPanel[] = [
  'task',
  'task-add',
  'link-add',
  'link-edit',
  'link-remove',
  'deadline',
  'bulk-shift',
  'export',
  'handoff',
];

function panelForms(panel: PlannerPanel, fixture: keyof typeof FIXTURES = 'web-release') {
  const plan = planFromPayload(FIXTURES[fixture]);
  const schema = buildPlannerPanelSchema({
    plan,
    selectedTaskId: plan.tasks[0]?.id ?? null,
    focusLinkId: plan.dependencies[0]?.id ?? null,
    panel,
  });
  return { plan, schema, forms: allNodes(schema.nodes) };
}

describe('project planner dynamic schema', () => {
  it('builds a read-only, valid report of the plan with a string table', () => {
    const { schema } = schemaFor('web-release');
    expect(inspectSchema(schema), JSON.stringify(inspectSchema(schema).errors)).toEqual({
      valid: true,
      errors: [],
    });

    const nodes = allNodes(schema.nodes);
    const types = new Set(nodes.map((node) => node.component_type));
    for (const type of ['card', 'text', 'table'] as const) {
      expect(types.has(type)).toBe(true);
    }
    // The canvas draws the schedule; the report never repeats it.
    for (const type of ['graph', 'timeline', 'form'] as const) {
      expect(types.has(type)).toBe(false);
    }

    const table = nodes.find((node): node is TableNode => node.component_type === 'table');
    expect(table).toBeDefined();
    expect(table?.props.columns).toEqual([
      'ID', 'Задача', 'Исполнитель', 'Старт', 'Финиш', 'Резерв', 'Критическая',
    ]);
    expect(table?.props.rows).toHaveLength(5);
    expect(table?.props.rows.every((row) =>
      row.length === table.props.columns.length
      && row.every((cell) => typeof cell === 'string'))).toBe(true);

    expect(nodes.some((node) =>
      node.component_type === 'text'
      && node.props.text.includes('state_version'))).toBe(true);
    expect(nodes.some((node) =>
      node.component_type === 'text'
      && node.props.text.includes('Срыв дедлайна'))).toBe(true);
  });

  it('keeps every editing form, one home per action', () => {
    const actions = new Map<PlannerPanel, string[]>();
    for (const panel of PANELS) {
      const { schema, forms } = panelForms(panel);
      expect(
        inspectSchema(schema),
        `${panel}: ${JSON.stringify(inspectSchema(schema).errors)}`,
      ).toEqual({ valid: true, errors: [] });
      actions.set(
        panel,
        forms
          .filter((node): node is FormNode => node.component_type === 'form')
          .map((node) => node.props.action),
      );
    }

    expect([...actions.values()].flat().sort()).toEqual([
      'add_dependency',
      'add_task',
      'bulk_shift_durations',
      'delete_task',
      'export',
      'handoff',
      'remove_dependencies',
      'set_deadline',
      'update_dependency',
      'update_task',
    ]);
    expect(actions.get('task')).toEqual(['update_task', 'delete_task']);
    expect(actions.get('link-edit')).toEqual(['update_dependency']);
    expect(actions.get('deadline')).toEqual(['set_deadline']);
  });

  it('preselects the task and the link a canvas gesture asked for', () => {
    const plan = planFromPayload(webRelease);
    const taskPanel = allNodes(buildPlannerPanelSchema({
      plan,
      selectedTaskId: 't3',
      panel: 'task',
    }).nodes);
    const title = taskPanel.find(
      (node): node is Extract<Node, { component_type: 'input' }> =>
        node.component_type === 'input' && node.props.name === 'title',
    );
    expect(title?.props.value).toBe(plan.tasks.find((task) => task.id === 't3')?.title);

    const linkId = plan.dependencies[2].id;
    const linkPanel = allNodes(buildPlannerPanelSchema({
      plan,
      selectedTaskId: null,
      focusLinkId: linkId,
      panel: 'link-edit',
    }).nodes);
    const linkSelect = linkPanel.find(
      (node): node is Extract<Node, { component_type: 'filter' }> =>
        node.component_type === 'filter' && node.props.name === 'id',
    );
    expect(linkSelect?.props.value).toBe(linkId);
  });

  it('explains a task panel before a task is selected', () => {
    const { schema, forms } = panelForms('deadline');
    expect(inspectSchema(schema)).toEqual({ valid: true, errors: [] });
    expect(forms.some((node) => node.component_type === 'form')).toBe(true);

    const empty = buildPlannerPanelSchema({
      plan: planFromPayload(webRelease),
      selectedTaskId: null,
      panel: 'task',
    });
    expect(allNodes(empty.nodes).some((node) => node.component_type === 'form')).toBe(false);
  });

  it.each(Object.keys(FIXTURES) as (keyof typeof FIXTURES)[])(
    'parses the %s fixture and builds a valid report for every filter',
    (fixture) => {
      const plan = planFromPayload(FIXTURES[fixture]);
      const assessment = assessPlan(plan);
      expect(assessment.conflicts.map((conflict) => conflict.type)).toEqual(
        EXPECTED_CONFLICTS[fixture],
      );

      for (const planFilter of PLANNER_FILTER_OPTIONS) {
        const schema = buildPlannerReportSchema(plan, assessment, 1, planFilter);
        const inspection = inspectSchema(schema);
        expect(
          inspection,
          `${fixture}/${planFilter}: ${JSON.stringify(inspection.errors)}`,
        ).toEqual({ valid: true, errors: [] });
      }
    },
  );

  it('filters visible tasks and edges for the critical path', () => {
    const { plan, assessment } = schemaFor('overlap-conflict');
    expect(plan.tasks.find((task) => task.id === 'api')).toMatchObject({ x: 120, y: 180.5 });

    const critical = filterAssessment(assessment, 'Критический путь');
    expect(critical.scheduled.map((task) => task.id)).toEqual(['api', 'ui']);
    expect(critical.edges).toHaveLength(1);
  });

  it('maps filter labels to engine states', () => {
    expect(PLANNER_FILTER_OPTIONS).toEqual(['Все', 'Только конфликты', 'Критический путь']);
    expect(planFilterFromValue('Только конфликты')).toBe('Только конфликты');
    expect(planFilterFromValue('unknown')).toBe('Все');
    expect(viewModeFromValue('Таймлайн')).toBe('timeline');
    expect(viewModeFromValue('unknown')).toBe('graph');
  });

  it('generates collision-free task ids for the simple add form', () => {
    const plan = planFromPayload(webRelease);
    const first = nextTaskId(plan, 'task');
    expect(first).toMatch(/^task-\d+$/);
    expect(plan.tasks.some((task) => task.id === first)).toBe(false);
    expect(nextTaskId({ ...plan, tasks: [...plan.tasks, { ...plan.tasks[0], id: 'task-1' }] }, 'task'))
      .toBe('task-2');
    expect(nextTaskId(plan, 'docs')).toBe('docs-1');
    expect(nextTaskId({ ...plan, tasks: [...plan.tasks, { ...plan.tasks[0], id: 'docs-1' }] }, 'docs'))
      .toBe('docs-2');
  });
});

describe('planner action mapping', () => {
  it('builds complete operations for local preview and backend persistence', () => {
    const plan = planFromPayload(webRelease);

    const update = buildPlannerOperation(
      'update_task',
      { title: 'Новый API', assignee: 'QA', duration_days: 4 },
      plan,
      't1',
    );
    expect(update).toMatchObject({
      action: 'update_task',
      task: {
        id: 't1',
        title: 'Новый API',
        assignee: 'QA',
        duration_days: 4,
      },
    });

    expect(buildPlannerOperation(
      'add_task',
      { id: 'docs', title: 'Docs', assignee: 'Writer', duration_days: 2 },
      plan,
      null,
    )).toEqual({
      action: 'add_task',
      task: { id: 'docs', title: 'Docs', assignee: 'Writer', duration_days: 2 },
    });

    // The simplified form asks for a title only; the id is generated.
    const generated = buildPlannerOperation(
      'add_task',
      { title: 'Docs', assignee: '', duration_days: 2 },
      plan,
      null,
    );
    expect(generated).toMatchObject({ action: 'add_task', task: { title: 'Docs', assignee: 'Unassigned' } });
    if (generated?.action === 'add_task') {
      expect(generated.task.id).toMatch(/^task-\d+$/);
      expect(plan.tasks.some((task) => task.id === generated.task.id)).toBe(false);
    }

    expect(buildPlannerOperation(
      'add_dependency',
      { id: 'docs-release', from_task_id: 't4', to_task_id: 't5', relation: '', lag_days: '' },
      plan,
      't4',
    )).toEqual({
      action: 'add_dependency',
      dependency: {
        id: 'docs-release',
        from_task_id: 't4',
        to_task_id: 't5',
        relation: 'finish_to_start',
        lag_days: 0,
      },
    });

    // Reference-style picker: id and relation are derived from the choices.
    expect(buildPlannerOperation(
      'add_dependency',
      { from_task_id: 't1', to_task_id: 't2', depth: 'start_to_start', early: 'Да' },
      plan,
      't1',
    )).toMatchObject({
      action: 'add_dependency',
      dependency: { id: 't1-t2', relation: 'start_to_start', lag_days: 0 },
    });

    expect(buildPlannerOperation(
      'set_deadline',
      { target_deadline_day: null },
      plan,
      't1',
    )).toEqual({ action: 'set_deadline', target_deadline_day: null });

    expect(buildPlannerOperation(
      'bulk_shift_durations',
      { task_ids: 't1, t2', delta_days: 2 },
      plan,
      't1',
    )).toEqual({
      action: 'bulk_shift_durations',
      task_ids: ['t1', 't2'],
      delta_days: 2,
    });

    expect(buildPlannerOperation('delete_task', {}, plan, 't1')).toEqual({
      action: 'delete_task',
      task_id: 't1',
    });
    expect(buildPlannerOperation('export', {}, plan, null)).toEqual({ action: 'export' });
    expect(buildPlannerOperation('handoff', {}, plan, null)).toBeNull();
  });

  it('rejects invalid action payloads before a request is made', () => {
    const plan = planFromPayload(webRelease);
    expect(() => buildPlannerOperation(
      'update_task',
      { title: 'X', assignee: 'Y', duration_days: 1 },
      plan,
      null,
    )).toThrow(/выберите задачу/i);
    expect(() => buildPlannerOperation(
      'bulk_shift_durations',
      { task_ids: 't1', delta_days: 1 },
      plan,
      't1',
    )).toThrow(/минимум две/i);
    expect(() => buildPlannerOperation(
      'add_task',
      { id: 'x', title: 'X', duration_days: 1.5 },
      plan,
      null,
    )).toThrow(/целым числом/i);
    expect(() => buildPlannerOperation(
      'add_dependency',
      { id: 'd', from_task_id: 't1', to_task_id: 't2', depth: 'unknown' },
      plan,
      null,
    )).toThrow(/finish_to_start/i);
  });

  it('marks exactly the backend critical actions and summarizes handoff data', () => {
    expect(PROJECT_PLANNER_FIXTURES).toEqual([
      'web-release',
      'sprint-clean',
      'deadline-conflict',
      'cycle-conflict',
      'overlap-conflict',
    ]);
    expect(isCriticalPlannerAction('delete_task')).toBe(true);
    expect(isCriticalPlannerAction('bulk_shift_durations')).toBe(true);
    // Export is a plain button now: it is not asked for a confirmation.
    expect(isCriticalPlannerAction('export')).toBe(false);
    expect(isCriticalPlannerAction('update_task')).toBe(false);

    const plan = planFromPayload(webRelease);
    const assessment = assessPlan(plan);
    const summary = summarizeHandoff(plan, assessment, ['Добавлена задача docs'], 4);
    expect(summary).toMatchObject({
      state_version: 4,
      total_duration_days: 12,
      critical_path: ['t1', 't2', 't5'],
      changes: ['Добавлена задача docs'],
    });
    expect(summary.critical_path_titles[0]).toContain('Проектирование');
    expect(summary.conflicts[0]).toContain('negative_gap');
    expect(describePlannerOperation({ action: 'set_deadline', target_deadline_day: null }))
      .toContain('снят');
  });
});
