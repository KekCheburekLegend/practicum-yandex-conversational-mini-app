import { describe, expect, it } from 'vitest';
import type { DataExplorerRow } from '../../engines/dataExplorer';
import { inspectSchema, type Node } from '../../renderer/schema';
import type { UIAction } from '../../renderer/SchemaRenderer';
import {
  applyConfigAction,
  buildDataExplorerSchema,
  cloneConfig,
  configFromPayload,
  configsEqual,
  datasetFilename,
  emptyConfig,
  profileColumns,
  readDataset,
  toApiConfiguration,
  type ConfigActionContext,
} from './schema';

type CardNode = Extract<Node, { component_type: 'card' }>;
type ChartNode = Extract<Node, { component_type: 'chart' }>;
type FilterNode = Extract<Node, { component_type: 'filter' }>;
type FormNode = Extract<Node, { component_type: 'form' }>;
type InputNode = Extract<Node, { component_type: 'input' }>;
type TableNode = Extract<Node, { component_type: 'table' }>;

const rows: DataExplorerRow[] = [
  { category: 'книги', amount: 100, quantity: 2, active: true, comment: 'Новинка' },
  { category: 'курсы', amount: 200, quantity: 3, active: false, comment: null },
  { category: 'книги', amount: 300, quantity: 4, active: true, comment: 'Подарок' },
  { category: null, amount: 50, quantity: 5, active: null, comment: null },
];
const columns = ['category', 'amount', 'quantity', 'active', 'comment'];
const context: ConfigActionContext = {
  categoryColumn: 'category',
  stringColumns: ['category', 'comment'],
  numericColumns: ['amount', 'quantity'],
};

function collectNodes(nodes: readonly Node[]): Node[] {
  const result: Node[] = [];
  for (const node of nodes) {
    result.push(node);
    if ('nodes' in node) result.push(...collectNodes(node.nodes));
  }
  return result;
}

function findForm(nodes: readonly Node[], action: string): FormNode {
  const form = collectNodes(nodes).find(
    (node): node is FormNode => node.component_type === 'form' && node.props.action === action,
  );
  if (!form) throw new Error(`Форма ${action} не найдена`);
  return form;
}

function findFilter(nodes: readonly Node[], name: string): FilterNode {
  const filter = collectNodes(nodes).find(
    (node): node is FilterNode => node.component_type === 'filter' && node.props.name === name,
  );
  if (!filter) throw new Error(`Фильтр ${name} не найден`);
  return filter;
}

function findInput(nodes: readonly Node[], name: string): InputNode {
  const input = collectNodes(nodes).find(
    (node): node is InputNode => node.component_type === 'input' && node.props.name === name,
  );
  if (!input) throw new Error(`Поле ${name} не найдено`);
  return input;
}

function findCard(nodes: readonly Node[], title: string): CardNode {
  const card = collectNodes(nodes).find(
    (node): node is CardNode => node.component_type === 'card' && node.props.title === title,
  );
  if (!card) throw new Error(`Карточка ${title} не найдена`);
  return card;
}

function findTable(nodes: readonly Node[]): TableNode {
  const table = collectNodes(nodes).find(
    (node): node is TableNode => node.component_type === 'table',
  );
  if (!table) throw new Error('Таблица не найдена');
  return table;
}

function findChart(nodes: readonly Node[]): ChartNode {
  const chart = collectNodes(nodes).find(
    (node): node is ChartNode => node.component_type === 'chart',
  );
  if (!chart) throw new Error('Диаграмма не найдена');
  return chart;
}

function action(name: string, payload: UIAction['payload']): UIAction {
  return { app_id: 'data-explorer', action: name, payload };
}

describe('readDataset', () => {
  it('converts a server matrix into row objects keyed by column names', () => {
    const dataset = readDataset({
      columns: ['name', 'amount', 'active'],
      rows: [['книги', 10, true], ['курсы', null, false]],
    });
    expect(dataset.columns).toEqual(['name', 'amount', 'active']);
    expect(dataset.rows).toEqual([
      { name: 'книги', amount: 10, active: true },
      { name: 'курсы', amount: null, active: false },
    ]);
  });

  it('returns empty data for malformed input without throwing', () => {
    expect(readDataset(null)).toEqual({ columns: [], rows: [] });
    expect(readDataset({ rows: [[1]] })).toEqual({ columns: [], rows: [] });
  });
});

describe('configFromPayload', () => {
  it('restores filters, grouping and the multiply what-if', () => {
    const config = configFromPayload({
      configuration: {
        filters: [
          { column: 'category', operator: 'eq', value: 'книги' },
          { column: 'amount', operator: 'gte', value: 10 },
          { column: 'bad', operator: 'xor', value: 1 },
        ],
        group_by: 'category',
        what_if: { column: 'amount', operation: 'multiply', value: 1.2 },
      },
    });
    expect(config).toEqual({
      filters: [
        { column: 'category', operator: 'eq', value: 'книги' },
        { column: 'amount', operator: 'gte', value: 10 },
      ],
      group_by: 'category',
      what_if: { column: 'amount', operation: 'multiply', value: 1.2 },
      formulas: [],
    });
  });

  it('falls back to empty configuration and validates what-if bounds', () => {
    expect(configFromPayload({})).toEqual(emptyConfig());
    expect(configFromPayload({
      configuration: { what_if: { column: 'amount', value: 2000 } },
    }).what_if).toBeNull();
  });

  it('round-trips through the strict API configuration shape', () => {
    const config = {
      filters: [{ column: 'category' as const, operator: 'eq' as const, value: 'книги' }],
      group_by: 'category',
      what_if: { column: 'amount', operation: 'multiply' as const, value: 2 },
    };
    expect(toApiConfiguration(cloneConfig(config))).toEqual(config);
    expect(configsEqual(config, cloneConfig(config))).toBe(true);
    expect(configsEqual(config, emptyConfig())).toBe(false);
    // Formulas are local-only and never part of the saved configuration, so
    // they cannot make the config dirty or leak into the API payload.
    const withFormula = {
      ...config,
      filters: [{ column: 'category' as const, operator: 'eq' as const, value: 'книги' }],
      formulas: [{ name: 'total', text: 'total = amount * 2' }],
    };
    expect(configsEqual(withFormula, config)).toBe(true);
    expect(toApiConfiguration(withFormula)).toEqual(config);
  });
});

describe('buildDataExplorerSchema', () => {
  it('builds a schema accepted by the renderer', () => {
    const view = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 3,
      sourceRows: rows,
      columns,
      config: emptyConfig(),
      showFilters: true,
    });
    expect(inspectSchema(view.schema)).toEqual({ valid: true, errors: [] });
    expect(view.schema.app_id).toBe('data-explorer');
  });

  it('hides the filter form by default and shows the requested controls', () => {
    const hidden = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 1,
      sourceRows: rows,
      columns,
      config: emptyConfig(),
      showFilters: false,
    });
    expect(
      collectNodes(hidden.schema.nodes).some(
        node => node.component_type === 'form' && node.props.action === 'apply_filters',
      ),
    ).toBe(false);

    const shown = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 1,
      sourceRows: rows,
      columns,
      config: emptyConfig(),
      showFilters: true,
    });
    const form = findForm(shown.schema.nodes, 'apply_filters');
    expect(form.props.label).toBe('Фильтры');

    const category = findFilter(form.nodes, 'category');
    expect(category.props.action).toBe('category');
    expect(category.props.options).toEqual(['книги', 'курсы', 'Все']);

    const grouping = findFilter(form.nodes, 'group_by');
    expect(grouping.props.action).toBe('group_by');
    expect(grouping.props.options).toEqual(['category', 'comment', 'Без группировки']);
    expect(inspectSchema(shown.schema).valid).toBe(true);
  });

  it('exposes the what-if numeric column and multiplier inputs', () => {
    const view = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 2,
      sourceRows: rows,
      columns,
      config: emptyConfig(),
      showFilters: false,
    });
    const form = findForm(view.schema.nodes, 'apply_what_if');
    const column = findFilter(form.nodes, 'what_if_column');
    expect(column.props.options).toEqual(['amount', 'quantity']);
    expect(column.props.action).toBe('what_if_column');

    const multiplier = findInput(form.nodes, 'multiplier');
    expect(multiplier.props).toMatchObject({
      label: 'Множитель',
      type: 'number',
      value: 1,
      step: 0.1,
    });
    expect(inspectSchema(view.schema).valid).toBe(true);
  });

  it('derives table rows, aggregates and the grouped chart locally', () => {
    const view = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 4,
      sourceRows: rows,
      columns,
      config: {
        filters: [{ column: 'category', operator: 'eq', value: 'книги' }],
        group_by: 'category',
        what_if: { column: 'amount', operation: 'multiply', value: 2 },
      },
      showFilters: false,
    });

    expect(view.rows).toHaveLength(2);
    expect(view.table.columns).toEqual(columns);
    expect(view.table.rows).toEqual([
      ['книги', '200', '2', 'true', 'Новинка'],
      ['книги', '600', '4', 'true', 'Подарок'],
    ]);
    expect(view.aggregates.count).toBe(2);
    expect(view.aggregates.sums).toEqual({ amount: 800, quantity: 6 });
    expect(view.chart.values).toEqual([{ label: 'книги', value: 800 }]);

    const table = findTable(view.schema.nodes);
    expect(table.props.rows).toEqual(view.table.rows);
    const chart = findChart(view.schema.nodes);
    expect(chart.props.values).toEqual([{ label: 'книги', value: 800 }]);
    expect(inspectSchema(view.schema).valid).toBe(true);
  });

  it('shows the dataset header with version and sum metrics', () => {
    const view = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 7,
      sourceRows: rows,
      columns,
      config: emptyConfig(),
      showFilters: false,
      dirty: true,
    });
    const card = findCard(view.schema.nodes, 'Набор данных');
    const text = card.nodes
      .filter((node): node is Extract<Node, { component_type: 'text' }> => (
        node.component_type === 'text'
      ))
      .map(node => node.props.text);

    expect(text.some(line => line.includes('sales.csv'))).toBe(true);
    expect(text.some(line => line.includes('state_version') && line.includes('7'))).toBe(true);
    expect(text.some(line => line.includes('Строк в исходных данных: 4'))).toBe(true);
    expect(text.some(line => line.includes('Сумма amount: 650'))).toBe(true);
    expect(text.some(line => line.includes('несохранённые'))).toBe(true);
    expect(
      collectNodes(view.schema.nodes).some(
        node => node.component_type === 'text' && node.props.text === 'Исходные данные не изменяются',
      ),
    ).toBe(true);
  });

  it('adds an empty-state text when filters remove every row', () => {
    const view = buildDataExplorerSchema({
      filename: 'sales.csv',
      stateVersion: 1,
      sourceRows: rows,
      columns,
      config: {
        filters: [{ column: 'category', operator: 'eq', value: 'нет такой категории' }],
        group_by: null,
        what_if: null,
      },
      showFilters: false,
    });
    expect(findTable(view.schema.nodes).props.rows).toEqual([]);
    expect(
      collectNodes(view.schema.nodes).some(
        node => node.component_type === 'text'
          && node.props.text === 'Нет строк, удовлетворяющих выбранным фильтрам.',
      ),
    ).toBe(true);
    expect(inspectSchema(view.schema).valid).toBe(true);
  });
});

describe('profileColumns', () => {
  it('detects numeric and string columns and the category options', () => {
    expect(profileColumns(columns, rows)).toEqual({
      numericColumns: ['amount', 'quantity'],
      stringColumns: ['category', 'comment'],
      categoryColumn: 'category',
      categoryOptions: ['книги', 'курсы', 'Все'],
    });
    expect(profileColumns([], [])).toEqual({
      numericColumns: [],
      stringColumns: [],
      categoryColumn: null,
      categoryOptions: ['Все'],
    });
  });
});

describe('applyConfigAction', () => {
  it('applies category and grouping actions immediately', () => {
    const category = applyConfigAction(
      emptyConfig(),
      action('category', { value: 'книги' }),
      context,
    );
    expect(category.config.filters).toEqual([
      { column: 'category', operator: 'eq', value: 'книги' },
    ]);

    const grouped = applyConfigAction(
      category.config,
      action('group_by', { value: 'category' }),
      context,
    );
    expect(grouped.config.group_by).toBe('category');

    const all = applyConfigAction(
      grouped.config,
      action('category', { value: 'Все' }),
      context,
    );
    expect(all.config.filters).toEqual([]);

    const ungrouped = applyConfigAction(
      all.config,
      action('group_by', { value: 'Без группировки' }),
      context,
    );
    expect(ungrouped.config.group_by).toBeNull();
  });

  it('handles the filter form payload and ignores invalid group columns', () => {
    const result = applyConfigAction(
      emptyConfig(),
      action('apply_filters', { category: 'курсы', group_by: 'amount' }),
      context,
    );
    expect(result.error).toBeNull();
    expect(result.config).toEqual({
      filters: [{ column: 'category', operator: 'eq', value: 'курсы' }],
      group_by: null,
      what_if: null,
      formulas: [],
    });
  });

  it('adds a new computed column from the formula form', () => {
    const numericContext: ConfigActionContext = {
      ...context,
      baseRows: [
        { amount: 10, quantity: 2, category: 'книги' },
        { amount: 20, quantity: 3, category: 'курсы' },
      ],
    };
    const added = applyConfigAction(
      emptyConfig(),
      action('add_formula', { formula: 'total = amount * quantity' }),
      numericContext,
    );
    expect(added.error).toBeNull();
    expect(added.config.formulas).toEqual([{ name: 'total', text: 'total = amount * quantity' }]);
    expect(added.notice).toContain('total');

    const unknown = applyConfigAction(
      emptyConfig(),
      action('add_formula', { formula: 'total = amount * cost' }),
      numericContext,
    );
    expect(unknown.error).toMatch(/cost/);

    const textColumn = applyConfigAction(
      emptyConfig(),
      action('add_formula', { formula: 'bad = category + 1' }),
      numericContext,
    );
    expect(textColumn.error).toMatch(/category/);
  });

  it('applies and validates the what-if form payload', () => {
    const applied = applyConfigAction(
      emptyConfig(),
      action('apply_what_if', { what_if_column: 'amount', multiplier: 1.5 }),
      context,
    );
    expect(applied.error).toBeNull();
    expect(applied.config.what_if).toEqual({
      column: 'amount',
      operation: 'multiply',
      value: 1.5,
    });

    expect(
      applyConfigAction(
        emptyConfig(),
        action('apply_what_if', { what_if_column: 'category', multiplier: 2 }),
        context,
      ).error,
    ).toContain('числовую колонку');

    expect(
      applyConfigAction(
        emptyConfig(),
        action('apply_what_if', { what_if_column: 'amount', multiplier: null }),
        context,
      ).error,
    ).toContain('множитель');

    expect(
      applyConfigAction(
        emptyConfig(),
        action('apply_what_if', { what_if_column: 'amount', multiplier: 2000 }),
        context,
      ).error,
    ).toContain('от -1000 до 1000');
  });

  it('resets all configuration and ignores unknown actions', () => {
    const config = {
      filters: [{ column: 'category' as const, operator: 'eq' as const, value: 'книги' }],
      group_by: 'category',
      what_if: { column: 'amount', operation: 'multiply' as const, value: 2 },
    };
    // Reset and export are server-gated critical actions, not local edits.
    const reset = applyConfigAction(config, action('reset', {}), context);
    expect(reset.handled).toBe(false);
    expect(reset.config).toBe(config);

    const unknown = applyConfigAction(config, action('export', {}), context);
    expect(unknown.handled).toBe(false);
    expect(unknown.config).toBe(config);
  });
});

describe('datasetFilename', () => {
  it('extracts the payload filename and falls back safely', () => {
    expect(datasetFilename({ dataset: { filename: 'sales.json' } })).toBe('sales.json');
    expect(datasetFilename(null)).toBe('Без имени');
  });
});
