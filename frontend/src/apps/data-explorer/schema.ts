/**
 * Pure Data Explorer screen helpers.
 *
 * The dashboard schema is rebuilt from the immutable source rows and the local
 * configuration on every change. This module intentionally has no React or
 * network dependencies, so the interaction contract can be tested directly.
 */

import type { DataExplorerConfiguration } from '../../api/types';
import {
  computeDashboard,
  formatScalar,
  toRendererChart,
  toRendererTable,
  type DataExplorerAggregates,
  type DataExplorerConfig,
  type DataExplorerFilter,
  type DataExplorerRow,
  type DataExplorerWhatIf,
  type Scalar,
} from '../../engines/dataExplorer';
import type { Node, UISchema } from '../../renderer/schema';
import type { UIAction } from '../../renderer/SchemaRenderer';
import { parseFormulaForUi } from '../../engines/formula';

export const ALL_CATEGORIES = 'Все';
export const NO_GROUPING = 'Без группировки';

const MAX_FILTER_OPTIONS = 99;
const MAX_TABLE_ROWS = 1000;
const MAX_TEXT = 10_000;
const MAX_COLUMNS = 100;
const TEXT_SOFT_LIMIT = 9_000;

const FILTER_OPERATORS = ['eq', 'contains', 'gte', 'lte'] as const;

export type ColumnProfile = {
  numericColumns: string[];
  stringColumns: string[];
  categoryColumn: string | null;
  categoryOptions: string[];
};

export type DataExplorerSchemaInput = {
  filename: string;
  stateVersion: number;
  sourceRows: readonly DataExplorerRow[];
  columns: readonly string[];
  config: DataExplorerConfig;
  showFilters: boolean;
  dirty?: boolean;
};

export type DataExplorerSchemaView = {
  schema: UISchema;
  profile: ColumnProfile;
  aggregates: DataExplorerAggregates;
  rows: DataExplorerRow[];
  table: { columns: string[]; rows: string[][] };
  chart: { title: string; values: { label: string; value: number }[] };
};

export type ConfigActionContext = {
  categoryColumn: string | null;
  stringColumns: readonly string[];
  numericColumns: readonly string[];
  /** Source rows without the derived formula columns, for `add_formula`. */
  baseRows?: readonly DataExplorerRow[];
};

export type ConfigActionResult = {
  handled: boolean;
  config: DataExplorerConfig;
  error: string | null;
  /** Optional success message for the app to show instead of nothing. */
  notice?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilterOperator(value: unknown): value is DataExplorerFilter['operator'] {
  return typeof value === 'string' && (FILTER_OPERATORS as readonly string[]).includes(value);
}

function isScalar(value: unknown): value is Scalar {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

/** Converts a raw server cell into the scalar set supported by the engine. */
function asScalar(value: unknown): Scalar {
  return isScalar(value) ? value : null;
}

/** Restores the screen configuration from `state.payload.configuration`. */
export function configFromPayload(payload: unknown): DataExplorerConfig {
  const configuration = isRecord(payload) && isRecord(payload.configuration)
    ? payload.configuration
    : null;
  if (!configuration) return emptyConfig();

  const filters: DataExplorerFilter[] = [];
  if (Array.isArray(configuration.filters)) {
    for (const raw of configuration.filters.slice(0, 20)) {
      if (!isRecord(raw)) continue;
      if (typeof raw.column !== 'string' || raw.column.length === 0) continue;
      if (!isFilterOperator(raw.operator) || !isScalar(raw.value)) continue;
      // The backend filter contract also accepts null; the engine handles it
      // at runtime even though its public filter value type is narrower.
      filters.push({
        column: raw.column,
        operator: raw.operator,
        value: raw.value as DataExplorerFilter['value'],
      });
    }
  }

  const groupBy = typeof configuration.group_by === 'string' && configuration.group_by.length > 0
    ? configuration.group_by
    : null;

  let whatIf: DataExplorerWhatIf | null = null;
  if (isRecord(configuration.what_if)) {
    const candidate = configuration.what_if;
    const operation = candidate.operation ?? 'multiply';
    if (
      operation === 'multiply'
      && typeof candidate.column === 'string'
      && candidate.column.length > 0
      && typeof candidate.value === 'number'
      && Number.isFinite(candidate.value)
      && candidate.value >= -1000
      && candidate.value <= 1000
    ) {
      whatIf = { column: candidate.column, operation: 'multiply', value: candidate.value };
    }
  }

  return { filters, group_by: groupBy, what_if: whatIf, formulas: [] };
}

/** Extracts the original filename from a Data Explorer payload. */
export function datasetFilename(payload: unknown): string {
  if (
    isRecord(payload)
    && isRecord(payload.dataset)
    && typeof payload.dataset.filename === 'string'
    && payload.dataset.filename.length > 0
  ) {
    return payload.dataset.filename;
  }
  return 'Без имени';
}

/** Creates an empty configuration. Always returns fresh objects. */
export function emptyConfig(): DataExplorerConfig {
  return { filters: [], group_by: null, what_if: null, formulas: [] };
}

/** Deep-copies a configuration so state updates cannot mutate saved baselines. */
export function cloneConfig(config: DataExplorerConfig): DataExplorerConfig {
  return {
    filters: config.filters.map(filter => ({ ...filter })),
    group_by: config.group_by,
    what_if: config.what_if ? { ...config.what_if } : null,
    formulas: (config.formulas ?? []).map(formula => ({ ...formula })),
  };
}

/** Stable comparison used for the "unsaved changes" indicator. */
export function configsEqual(left: DataExplorerConfig, right: DataExplorerConfig): boolean {
  return serializeConfig(left) === serializeConfig(right);
}

function serializeConfig(config: DataExplorerConfig): string {
  return JSON.stringify({
    filters: config.filters.map(filter => ({
      column: filter.column,
      operator: filter.operator,
      value: filter.value,
    })),
    group_by: config.group_by,
    what_if: config.what_if
      ? {
          column: config.what_if.column,
          operation: config.what_if.operation,
          value: config.what_if.value,
        }
      : null,
    // Formulas are local-only; they still count as unsaved changes.
    formulas: (config.formulas ?? []),
  });
}

/** Converts the display configuration into the strict backend PUT contract. */
export function toApiConfiguration(config: DataExplorerConfig): DataExplorerConfiguration {
  return {
    filters: config.filters.map(filter => ({
      column: filter.column,
      operator: filter.operator,
      value: filter.value,
    })),
    group_by: config.group_by,
    what_if: config.what_if
      ? {
          column: config.what_if.column,
          operation: 'multiply',
          value: config.what_if.value,
        }
      : null,
  };
}

/**
 * Converts the server's `{ columns, rows }` matrix into row objects keyed by
 * column name. Unsupported values are defensive nulls; the source matrix is
 * never mutated.
 */
export function readDataset(data: unknown): {
  columns: string[];
  rows: DataExplorerRow[];
} {
  if (!isRecord(data)) return { columns: [], rows: [] };

  const columns = Array.isArray(data.columns)
    ? data.columns
        .map((column) => {
          if (typeof column === 'string') return column;
          if (isRecord(column) && typeof column.name === 'string') return column.name;
          return null;
        })
        .filter((column): column is string => typeof column === 'string' && column.length > 0)
    : [];
  if (columns.length === 0) return { columns: [], rows: [] };

  const rawRows = Array.isArray(data.rows) ? data.rows : [];
  const rows = rawRows.map((rawRow): DataExplorerRow => {
    if (Array.isArray(rawRow)) {
      return Object.fromEntries(
        columns.map((column, index) => [column, asScalar(rawRow[index])]),
      );
    }
    if (isRecord(rawRow)) {
      return Object.fromEntries(
        columns.map(column => [column, asScalar(rawRow[column])]),
      );
    }
    return Object.fromEntries(columns.map(column => [column, null]));
  });

  return { columns, rows };
}

/** Detects numeric/string columns and the category filter contract. */
export function profileColumns(
  columns: readonly string[],
  rows: readonly DataExplorerRow[],
): ColumnProfile {
  const numericColumns: string[] = [];
  const stringColumns: string[] = [];

  for (const column of columns) {
    let numeric = true;
    let string = true;
    let hasNumber = false;
    let hasString = false;

    for (const row of rows) {
      const value = row[column];
      if (value === null || value === undefined) continue;
      if (typeof value === 'number' && Number.isFinite(value)) {
        hasNumber = true;
        string = false;
      } else if (typeof value === 'string') {
        hasString = true;
        numeric = false;
      } else {
        numeric = false;
        string = false;
      }
    }

    if (numeric && hasNumber) numericColumns.push(column);
    if (string && hasString) stringColumns.push(column);
  }

  const categoryColumn = stringColumns[0] ?? null;
  const categoryOptions: string[] = [];
  if (categoryColumn) {
    const seen = new Set<string>();
    for (const row of rows) {
      const value = row[categoryColumn];
      if (typeof value !== 'string' || value === ALL_CATEGORIES || seen.has(value)) continue;
      seen.add(value);
      categoryOptions.push(value);
      if (categoryOptions.length >= MAX_FILTER_OPTIONS) break;
    }
  }

  return {
    numericColumns,
    stringColumns,
    categoryColumn,
    categoryOptions: [...categoryOptions, ALL_CATEGORIES],
  };
}

function withCategory(
  config: DataExplorerConfig,
  value: string,
  context: ConfigActionContext,
): DataExplorerConfig {
  const column = context.categoryColumn;
  if (!column) return config;

  const filters = config.filters.filter(filter => !(
    filter.column === column && filter.operator === 'eq'
  ));
  if (value !== ALL_CATEGORIES && value.length > 0) {
    filters.push({ column, operator: 'eq', value });
  }
  return { ...config, filters };
}

function normalizeGroupBy(value: string, context: ConfigActionContext): string | null {
  if (value === NO_GROUPING || value === ALL_CATEGORIES || value.length === 0) return null;
  return context.stringColumns.includes(value) ? value : null;
}

function actionError(config: DataExplorerConfig, message: string): ConfigActionResult {
  return { handled: true, config, error: message };
}

/**
 * Applies one Schema Renderer action to the local configuration.
 *
 * Immediate filter actions (`category`, `group_by`) and form submissions
 * (`apply_filters`, `apply_what_if`) are both supported. Unknown actions are
 * reported as unhandled so the host can pass them through unchanged.
 */
export function applyConfigAction(
  config: DataExplorerConfig,
  action: UIAction,
  context: ConfigActionContext,
): ConfigActionResult {
  const payload = action.payload;

  switch (action.action) {
    case 'category': {
      if (typeof payload.value !== 'string') {
        return { handled: true, config, error: null };
      }
      return { handled: true, config: withCategory(config, payload.value, context), error: null };
    }
    case 'group_by': {
      if (typeof payload.value !== 'string') {
        return { handled: true, config, error: null };
      }
      return {
        handled: true,
        config: { ...config, group_by: normalizeGroupBy(payload.value, context) },
        error: null,
      };
    }
    case 'apply_filters': {
      let next = config;
      if (typeof payload.category === 'string') {
        next = withCategory(next, payload.category, context);
      }
      if (typeof payload.group_by === 'string') {
        next = { ...next, group_by: normalizeGroupBy(payload.group_by, context) };
      }
      return { handled: true, config: next, error: null };
    }
    case 'apply_what_if': {
      const column = payload.what_if_column;
      const multiplier = payload.multiplier;
      if (typeof column !== 'string' || !context.numericColumns.includes(column)) {
        return actionError(config, 'Выберите числовую колонку для what-if.');
      }
      if (typeof multiplier !== 'number' || !Number.isFinite(multiplier)) {
        return actionError(config, 'Укажите числовой множитель what-if.');
      }
      if (multiplier < -1000 || multiplier > 1000) {
        return actionError(config, 'Множитель должен быть от -1000 до 1000.');
      }
      return {
        handled: true,
        config: {
          ...config,
          what_if: { column, operation: 'multiply', value: multiplier },
        },
        error: null,
      };
    }
    case 'what_if_column':
      // The what-if form applies the column and multiplier together on submit.
      return { handled: true, config, error: null };
    case 'reset':
      return { handled: true, config: emptyConfig(), error: null };
    case 'add_formula': {
      const text = typeof payload.formula === 'string' ? payload.formula.trim() : '';
      if (!text) return actionError(config, 'Введите формулу, например «total = price * qty».');
      if ((config.formulas ?? []).some(item => item.text === text)) {
        return actionError(config, 'Такая формула уже добавлена.');
      }
      const baseRows = context.baseRows ?? [];
      const existingColumns = baseRows.length > 0
        ? Object.keys(baseRows[0])
        : [...context.numericColumns, ...context.stringColumns];
      const parsed = parseFormulaForUi(text, existingColumns);
      if (!parsed.ok) return actionError(config, parsed.error);
      const unknown = parsed.variables.filter(name => !existingColumns.includes(name));
      if (unknown.length > 0) {
        return actionError(config, `Нет таких колонок: ${unknown.slice(0, 4).join(', ')}.`);
      }
      for (let index = 0; index < Math.min(baseRows.length, 50); index += 1) {
        const row = baseRows[index];
        const name = parsed.variables.find((variable) => typeof row[variable] !== 'number');
        if (name) return actionError(config, `Колонка «${name}» не числовая.`);
      }
      return {
        handled: true,
        config: { ...config, formulas: [...(config.formulas ?? []), { name: parsed.name, text }] },
        error: null,
        notice: `Колонка «${parsed.name}» добавлена: ${text}`,
      };
    }
    default:
      return { handled: false, config, error: null };
  }
}

function textNode(text: string): Node {
  const clipped = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
  return { component_type: 'text', props: { text: clipped } };
}

function form(label: string, action: string, nodes: Node[]): Node {
  return { component_type: 'form', props: { label, action }, nodes };
}

function clip(value: string): string {
  return value.length > TEXT_SOFT_LIMIT ? `${value.slice(0, TEXT_SOFT_LIMIT - 1)}…` : value;
}

function operatorLabel(operator: DataExplorerFilter['operator']): string {
  switch (operator) {
    case 'eq': return '=';
    case 'contains': return 'содержит';
    case 'gte': return '≥';
    case 'lte': return '≤';
    default: return operator;
  }
}

function summaryCard(
  input: DataExplorerSchemaInput,
  profile: ColumnProfile,
  aggregates: DataExplorerAggregates,
): Node {
  const nodes: Node[] = [
    textNode(`Файл: ${clip(input.filename)}`),
    textNode(`Версия состояния (state_version): ${input.stateVersion}`),
    textNode(`Строк в исходных данных: ${input.sourceRows.length}`),
    textNode(`Строк после фильтров: ${aggregates.count}`),
  ];

  if (input.dirty) {
    nodes.push(textNode('Есть несохранённые изменения конфигурации.'));
  }

  const sums = Object.entries(aggregates.sums);
  if (sums.length === 0) {
    nodes.push(textNode('Числовых колонок нет — суммы не рассчитаны.'));
  } else {
    for (const [name, value] of sums) {
      nodes.push(textNode(`Сумма ${clip(name)}: ${formatScalar(value)}`));
    }
  }

  const filterSummary = input.config.filters
    .map(filter => (
      `${clip(filter.column)} ${operatorLabel(filter.operator)} ${formatScalar(filter.value)}`
    ))
    .join('; ');
  nodes.push(textNode(`Фильтры: ${filterSummary ? clip(filterSummary) : 'нет'}`));
  nodes.push(textNode(
    `Группировка: ${input.config.group_by ? clip(input.config.group_by) : 'нет'}`,
  ));
  nodes.push(textNode(
    input.config.what_if
      ? `What-if: ${clip(input.config.what_if.column)} × ${input.config.what_if.value}`
      : 'What-if: нет',
  ));

  if (!profile.categoryColumn) {
    nodes.push(textNode('Строковая колонка для фильтра «Категория» не найдена.'));
  }

  return { component_type: 'card', props: { title: 'Набор данных' }, nodes };
}

function filterForm(profile: ColumnProfile): Node {
  return {
    component_type: 'form',
    props: { label: 'Фильтры', action: 'apply_filters' },
    nodes: [
      textNode('Выберите значения и нажмите «Фильтры», чтобы применить их.'),
      {
        component_type: 'filter',
        props: {
          label: 'Категория',
          options: profile.categoryOptions,
          action: 'category',
          name: 'category',
          value: profile.categoryOptions[0],
        },
      },
      {
        component_type: 'filter',
        props: {
          label: 'Группировка',
          options: [...profile.stringColumns, NO_GROUPING],
          action: 'group_by',
          name: 'group_by',
          value: NO_GROUPING,
        },
      },
    ],
  };
}

function formulaForm(config: DataExplorerConfig): Node {
  const nodes: Node[] = [
    textNode(
      'Колонка вычисляется по строке: «выручка = цена * количество». '
      + 'Доступны + − * / ^ и скобки; sum()/avg() принимаются как обычная колонка.',
    ),
  ];
  if ((config.formulas ?? []).length > 0) {
    nodes.push(textNode(
      `Свои колонки: ${(config.formulas ?? []).map((formula) => formula.name).join(', ')}.`,
    ));
  }
  nodes.push({
    component_type: 'input',
    props: {
      label: 'Формула',
      name: 'formula',
      type: 'text',
      placeholder: 'total = price * qty',
    },
  });
  return { component_type: 'form', props: { label: 'Новая колонка', action: 'add_formula' }, nodes };
}

function exportForm(dirty: boolean): Node {
  return form('Экспорт и итог', 'export', [
    textNode(dirty
      ? 'Есть несохранённые изменения: сначала нажмите «Сохранить конфигурацию».'
      : 'Копирует сохранённую конфигурацию и видимые строки в буфер обмена.'),
  ]);
}

function handoffForm(): Node {
  return form('Итог', 'handoff', [
    textNode('Передаёт текущую конфигурацию и метрики в чат Studio.'),
  ]);
}

function whatIfForm(config: DataExplorerConfig, profile: ColumnProfile): Node {
  return {
    component_type: 'form',
    props: { label: 'What-if', action: 'apply_what_if' },
    nodes: [
      textNode('Умножьте числовую колонку на множитель, не изменяя исходные данные.'),
      {
        component_type: 'filter',
        props: {
          label: 'Колонка',
          options: profile.numericColumns,
          action: 'what_if_column',
          name: 'what_if_column',
        },
      },
      {
        component_type: 'input',
        props: {
          label: 'Множитель',
          name: 'multiplier',
          type: 'number',
          value: config.what_if?.value ?? 1,
          step: 0.1,
        },
      },
    ],
  };
}

function resetForm(): Node {
  return {
    component_type: 'form',
    props: { label: 'Сбросить', action: 'reset' },
    nodes: [textNode('Очистить фильтры, группировку и what-if.')],
  };
}

/**
 * The board splits its forms by the control they belong to: the category
 * picker sits with the filter line, the formula form under the table it
 * extends. Each builder returns just that one form.
 */
export type DataExplorerPanel = 'category' | 'group-by' | 'formula' | 'what-if' | 'reset';

/** The current category / grouping, so a panel opens showing what is applied. */
function currentCategory(config: DataExplorerConfig): string | undefined {
  return config.filters.find(
    (item) => item.operator === 'eq' && typeof item.value === 'string',
  )?.value as string | undefined;
}

export function buildDataExplorerPanel(
  panel: DataExplorerPanel,
  input: DataExplorerSchemaInput,
  profile: ColumnProfile,
): Node {
  const { config } = input;
  switch (panel) {
    case 'category':
      return form('Применить категорию', 'category', [
        {
          component_type: 'filter',
          props: {
            label: 'Категория',
            options: profile.categoryOptions,
            action: 'category',
            name: 'category',
            value: currentCategory(config) ?? profile.categoryOptions[0],
          },
        },
      ]);
    case 'group-by':
      return form('Применить группировку', 'group_by', [
        {
          component_type: 'filter',
          props: {
            label: 'Группировка',
            options: [...profile.stringColumns, NO_GROUPING],
            action: 'group_by',
            name: 'group_by',
            value: config.group_by ?? NO_GROUPING,
          },
        },
      ]);
    case 'formula':
      return formulaForm(config);
    case 'what-if':
      return whatIfForm(config, profile);
    case 'reset':
      return resetForm();
    default:
      return textNode('');
  }
}

/** Builds the complete dashboard schema and its derived data. */
export function buildDataExplorerSchema(
  input: DataExplorerSchemaInput,
): DataExplorerSchemaView {
  const profile = profileColumns(input.columns, input.sourceRows);
  const dashboard = computeDashboard(input.sourceRows, input.config);
  // Derived columns are appended (and capped like the source columns) so the
  // table picks them up; `readDataset` still reports only the source schema.
  const displayColumns = input.columns.slice(0, MAX_COLUMNS);
  for (const formula of input.config.formulas ?? []) {
    if (!displayColumns.includes(formula.name) && displayColumns.length < MAX_COLUMNS) {
      displayColumns.push(formula.name);
    }
  }
  const table = toRendererTable(dashboard.rows.slice(0, MAX_TABLE_ROWS), displayColumns);
  const chart = toRendererChart(dashboard.aggregates);

  const nodes: Node[] = [
    textNode('Исходные данные не изменяются'),
    summaryCard(input, profile, dashboard.aggregates),
  ];

  if (input.showFilters) {
    nodes.push(filterForm(profile));
    if (profile.numericColumns.length > 0) nodes.push(formulaForm(input.config));
  }
  if (profile.numericColumns.length > 0) nodes.push(whatIfForm(input.config, profile));
  nodes.push(exportForm(input.dirty === true), handoffForm());
  nodes.push(resetForm());

  if (chart.values.length === 0) {
    nodes.push(textNode(
      dashboard.rows.length === 0
        ? 'Нет строк для диаграммы: измените фильтры.'
        : 'Выберите группировку, чтобы увидеть суммы по группам.',
    ));
  }
  nodes.push({ component_type: 'chart', props: chart });

  if (displayColumns.length === 0) {
    nodes.push(textNode('В наборе данных нет колонок для таблицы.'));
  } else {
    if (dashboard.rows.length === 0) {
      nodes.push(textNode('Нет строк, удовлетворяющих выбранным фильтрам.'));
    }
    if (dashboard.rows.length > MAX_TABLE_ROWS) {
      nodes.push(textNode(`Показаны первые ${MAX_TABLE_ROWS} строк из ${dashboard.rows.length}.`));
    }
    nodes.push({ component_type: 'table', props: table });
  }

  return {
    schema: { schema_version: '1.0', app_id: 'data-explorer', nodes },
    profile,
    aggregates: dashboard.aggregates,
    rows: dashboard.rows,
    table,
    chart,
  };
}
