import {
  buildGraph,
  buildTaskTable,
  buildTimeline,
  findConflictsForTask,
  hasCriticalConflict,
  type PlannerAssessment,
  type PlannerPlan,
  type PlannerTask,
} from '../../engines/projectPlanner';
import type { Node, UISchema } from '../../renderer/schema';

export const PLANNER_VIEW_OPTIONS = ['Граф', 'Таймлайн'] as const;
export const PLANNER_FILTER_OPTIONS = ['Все', 'Только конфликты', 'Критический путь'] as const;

export type PlannerViewMode = 'graph' | 'timeline';
export type PlannerFilter = (typeof PLANNER_FILTER_OPTIONS)[number];

export interface PlannerSchemaInput {
  plan: PlannerPlan;
  assessment: PlannerAssessment;
  stateVersion: number;
  viewMode: PlannerViewMode;
  planFilter: PlannerFilter;
  selectedTaskId: string | null;
}

type InputOptions = {
  value?: string | number;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  required?: boolean;
};

const MAX_CONFLICT_LINES = 60;
const MAX_GRAPH_EDGES = 100;

function text(value: string): Node {
  return { component_type: 'text', props: { text: value } };
}

function card(title: string, nodes: Node[]): Node {
  return { component_type: 'card', props: { title }, nodes };
}

function filter(
  label: string,
  action: string,
  name: string,
  options: readonly string[],
): Node {
  return {
    component_type: 'filter',
    props: { label, action, name, options: [...options] },
  };
}

function inputField(
  label: string,
  name: string,
  type: 'text' | 'number',
  options: InputOptions = {},
): Node {
  const props: Extract<Node, { component_type: 'input' }>['props'] = {
    label,
    name,
    type,
  };
  if (options.value !== undefined) props.value = options.value;
  if (options.placeholder !== undefined) props.placeholder = options.placeholder;
  if (options.min !== undefined) props.min = options.min;
  if (options.max !== undefined) props.max = options.max;
  if (options.step !== undefined) props.step = options.step;
  if (options.required !== undefined) props.required = options.required;
  return { component_type: 'input', props };
}

function form(label: string, action: string, nodes: Node[]): Node {
  return { component_type: 'form', props: { label, action }, nodes };
}

export function viewModeFromValue(value: string): PlannerViewMode {
  return value === 'Таймлайн' ? 'timeline' : 'graph';
}

export function planFilterFromValue(value: string): PlannerFilter {
  return PLANNER_FILTER_OPTIONS.includes(value as PlannerFilter)
    ? (value as PlannerFilter)
    : 'Все';
}

function matchesFilter(task: PlannerAssessment['scheduled'][number], filterValue: PlannerFilter): boolean {
  if (filterValue === 'Только конфликты') return task.has_conflict;
  if (filterValue === 'Критический путь') return task.is_critical;
  return true;
}

/**
 * Narrows the assessment for the graph/timeline/table while keeping the
 * header counters based on the full plan. Graph edges are dropped when either
 * endpoint is hidden so the renderer contract never sees dangling edges.
 */
export function filterAssessment(
  assessment: PlannerAssessment,
  filterValue: PlannerFilter,
): PlannerAssessment {
  if (filterValue === 'Все') return assessment;
  const scheduled = assessment.scheduled.filter((task) => matchesFilter(task, filterValue));
  const visible = new Set(scheduled.map((task) => task.id));
  return {
    ...assessment,
    scheduled,
    edges: assessment.edges.filter(
      (edge) => visible.has(edge.from_task_id) && visible.has(edge.to_task_id),
    ),
  };
}

function criticalPathLabel(plan: PlannerPlan, assessment: PlannerAssessment): string {
  if (assessment.critical_path.length === 0) return '—';
  const titles = new Map(plan.tasks.map((task) => [task.id, task.title]));
  return assessment.critical_path
    .map((id) => `${id} — ${titles.get(id) ?? 'задача'}`)
    .join(' → ');
}

function conflictLine(
  conflict: PlannerAssessment['conflicts'][number],
): string {
  const tasks = conflict.task_ids.length > 0 ? conflict.task_ids.join(', ') : 'нет';
  return `[${conflict.severity.toUpperCase()}] ${conflict.type}: ${conflict.message} (задачи: ${tasks})`;
}

function selectedTaskLabel(task: PlannerTask | undefined): string {
  return task ? `${task.id} — ${task.title}` : 'Задача не выбрана';
}

export function buildPlannerSchema(options: PlannerSchemaInput): UISchema {
  const { plan, assessment, stateVersion, viewMode, planFilter, selectedTaskId } = options;
  const selectedTask = plan.tasks.find((task) => task.id === selectedTaskId);
  const visible = filterAssessment(assessment, planFilter);
  const graph = buildGraph(visible);
  const timeline = buildTimeline(visible);
  const table = buildTaskTable(visible);
  const selectedConflicts = selectedTaskId
    ? findConflictsForTask(assessment, selectedTaskId)
    : [];
  const criticalPathsConflict = hasCriticalConflict(assessment);
  const criticalConflicts = assessment.conflicts.filter(
    (conflict) => conflict.severity === 'critical',
  ).length;

  const header: Node = card(plan.title, [
    text(`Версия состояния (state_version): ${stateVersion}`),
    text(`Длительность проекта: ${assessment.total_duration_days} дн.`),
    text(`Критический путь: ${criticalPathLabel(plan, assessment)}`),
    text(`Конфликтов: ${assessment.conflicts.length} (критических: ${criticalConflicts})`),
    ...(plan.target_deadline_day !== null && plan.target_deadline_day !== undefined
      ? [text(`Целевой дедлайн: день ${plan.target_deadline_day}`)]
      : [text('Целевой дедлайн не задан')]),
    ...(criticalPathsConflict
      ? [text('Есть критические конфликты: проверьте план до экспорта.')]
      : []),
  ]);

  const taskIds = plan.tasks.map((task) => task.id);
  const controls: Node = card('Вид и фильтры', [
    text(
      `Текущий вид: ${viewMode === 'graph' ? 'Граф' : 'Таймлайн'}. ` +
      `Фильтр задач: ${planFilter}.`,
    ),
    filter('Вид', 'planner_view_mode', 'view_mode', PLANNER_VIEW_OPTIONS),
    filter('Задачи', 'planner_filter_tasks', 'plan_filter', PLANNER_FILTER_OPTIONS),
    filter(
      'Выбранная задача',
      'planner_select_task',
      'selected_task_id',
      taskIds.length > 0 ? taskIds : ['—'],
    ),
    text(`Выбрано: ${selectedTaskLabel(selectedTask)}`),
    text(
      selectedConflicts.length > 0
        ? `Конфликты выбранной задачи: ${selectedConflicts.map((conflict) => conflict.type).join(', ')}`
        : 'Конфликтов выбранной задачи нет',
    ),
  ]);

  const conflictNodes: Node[] = assessment.conflicts.length === 0
    ? [text('Конфликтов не обнаружено')]
    : assessment.conflicts
      .slice(0, MAX_CONFLICT_LINES)
      .map((conflict) => text(conflictLine(conflict)));
  if (assessment.conflicts.length > MAX_CONFLICT_LINES) {
    conflictNodes.push(
      text(`… и ещё ${assessment.conflicts.length - MAX_CONFLICT_LINES} конфликтов`),
    );
  }

  const viewNode: Node = viewMode === 'graph'
    ? card('Граф зависимостей', [
      {
        component_type: 'graph',
        props: {
          title: graph.title,
          nodes: graph.nodes,
          edges: graph.edges.slice(0, MAX_GRAPH_EDGES),
        },
      },
    ])
    : card('Таймлайн', [
      { component_type: 'timeline', props: timeline },
    ]);

  const editNodes: Node[] = [];
  if (selectedTask) {
    editNodes.push(
      text(`Редактируется: ${selectedTaskLabel(selectedTask)}`),
      form('Изменить выбранную задачу', 'update_task', [
        inputField('Название', 'title', 'text', { value: selectedTask.title, required: true }),
        inputField('Исполнитель', 'assignee', 'text', {
          value: selectedTask.assignee,
          required: true,
        }),
        inputField('Длительность, дн.', 'duration_days', 'number', {
          value: selectedTask.duration_days,
          min: 1,
          max: 365,
          step: 1,
          required: true,
        }),
      ]),
    );
  } else {
    editNodes.push(text('Выберите задачу, чтобы изменить или удалить её.'));
  }

  editNodes.push(
    form('Добавить задачу', 'add_task', [
      inputField('ID задачи', 'id', 'text', { placeholder: 'docs', required: true }),
      inputField('Название', 'title', 'text', { placeholder: 'Подготовить документацию', required: true }),
      inputField('Исполнитель', 'assignee', 'text', { placeholder: 'Writer' }),
      inputField('Длительность, дн.', 'duration_days', 'number', {
        value: 2,
        min: 1,
        max: 365,
        step: 1,
        required: true,
      }),
    ]),
  );

  if (plan.tasks.length >= 2) {
    editNodes.push(
      form('Добавить зависимость', 'add_dependency', [
        inputField('ID зависимости', 'id', 'text', { placeholder: 'docs-release', required: true }),
        inputField('От задачи, ID', 'from_task_id', 'text', {
          value: selectedTaskId ?? '',
          placeholder: 't1',
          required: true,
        }),
        inputField('К задаче, ID', 'to_task_id', 'text', { placeholder: 't2', required: true }),
        inputField('Тип связи', 'relation', 'text', { value: 'finish_to_start' }),
        inputField('Лаг, дн.', 'lag_days', 'number', { value: 0, min: -30, max: 90, step: 1 }),
      ]),
      form('Массовый сдвиг длительностей (критично)', 'bulk_shift_durations', [
        inputField('ID задач через запятую', 'task_ids', 'text', {
          value: selectedTaskId ?? '',
          placeholder: 't1, t2',
          required: true,
        }),
        inputField('Сдвиг, дн.', 'delta_days', 'number', {
          value: 1,
          min: -60,
          max: 180,
          step: 1,
          required: true,
        }),
      ]),
    );
  }

  editNodes.push(
    form('Задать дедлайн', 'set_deadline', [
      inputField('Целевой дедлайн, день', 'target_deadline_day', 'number', {
        ...(plan.target_deadline_day !== null && plan.target_deadline_day !== undefined
          ? { value: plan.target_deadline_day }
          : {}),
        min: 1,
        max: 3650,
        step: 1,
        placeholder: 'Пусто — снять дедлайн',
      }),
    ]),
  );

  if (selectedTask) {
    editNodes.push(
      form('Удалить выбранную задачу (критично)', 'delete_task', [
        text(
          `Будет удалена задача ${selectedTask.id} «${selectedTask.title}» ` +
          'и связанные зависимости.',
        ),
      ]),
    );
  }

  editNodes.push(
    form('Экспортировать план (критично)', 'export', [
      text('Экспорт требует подтверждения и возвращает полный JSON состояния плана.'),
    ]),
  );

  return {
    schema_version: '1.0',
    app_id: 'project-planner',
    nodes: [
      header,
      controls,
      card('Конфликты расписания', conflictNodes),
      viewNode,
      card('Задачи', [
        ...(visible.scheduled.length === 0
          ? [text('По выбранному фильтру задач нет.')]
          : []),
        { component_type: 'table', props: table },
      ]),
      card('Редактирование плана', editNodes),
      card('Возврат в чат', [
        text('Итог содержит критический путь, конфликты и изменения текущей сессии.'),
        form('Вернуть итог в чат', 'handoff', []),
      ]),
    ],
  };
}
