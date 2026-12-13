import {
  buildTaskTable,
  hasCriticalConflict,
  type PlannerAssessment,
  type PlannerPlan,
} from '../../engines/projectPlanner';
import type { Node, UISchema } from '../../renderer/schema';

export const PLANNER_VIEW_OPTIONS = ['Граф', 'Таймлайн'] as const;
export const PLANNER_FILTER_OPTIONS = ['Все', 'Только конфликты', 'Критический путь'] as const;

export type PlannerViewMode = 'graph' | 'timeline';
export type PlannerFilter = (typeof PLANNER_FILTER_OPTIONS)[number];

type InputOptions = {
  value?: string | number;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  required?: boolean;
};

const MAX_CONFLICT_LINES = 60;

function text(value: string): Node {
  return { component_type: 'text', props: { text: value } };
}

function card(title: string, nodes: Node[]): Node {
  return { component_type: 'card', props: { title }, nodes };
}

/** `initial` prefills a select, e.g. the link clicked on the graph. */
function filter(
  label: string,
  action: string,
  name: string,
  options: readonly string[],
  initial?: string,
): Node {
  return {
    component_type: 'filter',
    props: {
      label,
      action,
      name,
      options: [...options],
      ...(initial ? { value: initial } : {}),
    },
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

/** Read-only report of the plan; the canvas already shows the plan itself. */
export function buildPlannerReportSchema(
  plan: PlannerPlan,
  assessment: PlannerAssessment,
  stateVersion: number,
  planFilter: PlannerFilter,
): UISchema {
  const visible = filterAssessment(assessment, planFilter);
  const table = buildTaskTable(visible);
  const criticalPathsConflict = hasCriticalConflict(assessment);
  const criticalConflicts = assessment.conflicts.filter(
    (conflict) => conflict.severity === 'critical',
  ).length;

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

  return {
    schema_version: '1.0',
    app_id: 'project-planner',
    nodes: [
      header,
      card('Конфликты расписания', conflictNodes),
      card('Задачи', [
        ...(visible.scheduled.length === 0
          ? [text('По выбранному фильтру задач нет.')]
          : []),
        { component_type: 'table', props: table },
      ]),
    ],
  };
}

/**
 * The forms are split by job so each one sits on the control it belongs to:
 * the selected task's card, the deadline line, a dated link in the canvas, etc.
 */
export type PlannerPanel =
  | 'task'
  | 'task-add'
  | 'link-add'
  | 'link-edit'
  | 'link-remove'
  | 'deadline'
  | 'bulk-shift'
  | 'export'
  | 'handoff';

export type PlannerPanelsInput = {
  plan: PlannerPlan;
  selectedTaskId: string | null;
  /** Link picked on the graph: its editor opens with this id preselected. */
  focusLinkId?: string | null;
  panel: PlannerPanel;
};

export function buildPlannerPanelSchema(options: PlannerPanelsInput): UISchema {
  const { plan, selectedTaskId, focusLinkId, panel } = options;
  const selectedTask = plan.tasks.find((task) => task.id === selectedTaskId);
  const taskIds = plan.tasks.map((task) => task.id);
  const nodes: Node[] = [];

  switch (panel) {
    case 'task': {
      if (!selectedTask) {
        nodes.push(text('Сначала выберите задачу на канвасе.'));
        break;
      }
      nodes.push(
        form('Сохранить задачу', 'update_task', [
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
        form('Удалить задачу (критично)', 'delete_task', [
          text(
            `Будет удалена задача ${selectedTask.id} «${selectedTask.title}» ` +
            'и связанные с ней зависимости.',
          ),
        ]),
      );
      break;
    }
    case 'task-add':
      nodes.push(
        form('Добавить задачу', 'add_task', [
          inputField('Название', 'title', 'text', { placeholder: 'Подготовить документацию', required: true }),
          inputField('Исполнитель', 'assignee', 'text', { placeholder: 'Writer' }),
          inputField('Длительность, дн.', 'duration_days', 'number', {
            value: 2,
            min: 1,
            max: 365,
            step: 1,
            required: true,
          }),
          inputField('ID (необязательно)', 'id', 'text', {
            placeholder: 'Сгенерируется автоматически',
          }),
        ]),
      );
      break;
    case 'link-add': {
      if (plan.tasks.length < 2) {
        nodes.push(text('Добавьте вторую задачу, чтобы связать их.'));
        break;
      }
      nodes.push(
        form('Добавить связь', 'add_dependency', [
          filter(
            'После задачи',
            'select_add_dep_from',
            'from_task_id',
            taskIds,
            selectedTaskId ?? undefined,
          ),
          filter('Идёт задача', 'select_add_dep_to', 'to_task_id', taskIds),
          filter('Порядок', 'select_add_dep_depth', 'depth', ['finish_to_start', 'start_to_start']),
          inputField('Лаг, дн.', 'lag_days', 'number', { value: 0, min: -30, max: 90, step: 1 }),
          inputField('ID связи (необязательно)', 'id', 'text', {
            placeholder: 'Сгенерируется как from-to',
          }),
        ]),
      );
      break;
    }
    case 'link-edit': {
      if (plan.dependencies.length === 0) {
        nodes.push(text('Связей в плане ещё нет.'));
        break;
      }
      // The server has no `update_dependency`: the app removes the link and
      // adds it back with a fresh id, so only order and lag change here.
      const linkIds = plan.dependencies.map((dependency) => dependency.id);
      const focused = focusLinkId ?? plan.dependencies[0].id;
      const focusedLink = plan.dependencies.find((dependency) => dependency.id === focused)
        ?? plan.dependencies[0];
      const from = plan.tasks.find((task) => task.id === focusedLink.from_task_id);
      const to = plan.tasks.find((task) => task.id === focusedLink.to_task_id);
      nodes.push(
        text(`${focusedLink.id}: ${from?.id ?? focusedLink.from_task_id} → ${to?.id ?? focusedLink.to_task_id}`),
        form('Сохранить связь', 'update_dependency', [
          filter('Связь', 'select_update_dep_link', 'id', linkIds, focused),
          filter(
            'Порядок',
            'select_update_dep_depth',
            'depth',
            ['finish_to_start', 'start_to_start'],
            focusedLink.relation,
          ),
          inputField('Лаг, дн.', 'lag_days', 'number', {
            value: focusedLink.lag_days,
            min: -30,
            max: 90,
            step: 1,
          }),
        ]),
      );
      break;
    }
    case 'link-remove': {
      if (plan.dependencies.length === 0) {
        nodes.push(text('Связей в плане ещё нет.'));
        break;
      }
      nodes.push(
        text(plan.dependencies.map((dependency) => dependency.id).join(', ')),
        form('Удалить выбранные связи', 'remove_dependencies', [
          inputField('ID связей через запятую', 'dependency_ids', 'text', {
            value: focusLinkId ?? plan.dependencies[0].id,
            required: true,
          }),
        ]),
      );
      break;
    }
    case 'deadline':
      nodes.push(
        form(plan.target_deadline_day !== null && plan.target_deadline_day !== undefined
          ? 'Обновить дедлайн'
          : 'Задать дедлайн', 'set_deadline', [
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
      break;
    case 'bulk-shift': {
      if (plan.tasks.length < 1) {
        nodes.push(text('В плане нет задач.'));
        break;
      }
      nodes.push(
        text('Меняет длительность сразу у нескольких задач — действие требует подтверждения.'),
        form('Сдвинуть длительности', 'bulk_shift_durations', [
          inputField('ID задач через запятую', 'task_ids', 'text', {
            value: selectedTaskId ?? '',
            placeholder: taskIds.slice(0, 2).join(', '),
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
      break;
    }
    case 'export':
      nodes.push(
        text('Скачает полный JSON состояния плана в панель «Экспорт».'),
        form('Экспортировать план', 'export', []),
      );
      break;
    case 'handoff':
      nodes.push(
        text('Итог содержит критический путь, конфликты и изменения текущей сессии.'),
        form('Вернуть итог в чат', 'handoff', []),
      );
      break;
    default:
      break;
  }

  return { schema_version: '1.0', app_id: 'project-planner', nodes };
}
