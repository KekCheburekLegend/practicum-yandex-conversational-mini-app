import { describe, expect, it } from 'vitest';
import { inspectSchema } from '../renderer/schema';
import {
  applyFilters,
  applyWhatIf,
  computeDashboard,
  formatScalar,
  groupAndAggregate,
  toRendererChart,
  toRendererTable,
  type DataExplorerConfig,
  type DataExplorerRow,
} from './dataExplorer';

const sourceRows: DataExplorerRow[] = [
  { category: 'книги', amount: 100, quantity: 2, active: true, comment: 'Новинка' },
  { category: 'курсы', amount: 200, quantity: 3, active: false, comment: null },
  { category: 'книги', amount: 300, quantity: 4, active: true, comment: 'Подарок' },
  { category: 'курсы', amount: null, quantity: 5, active: false, comment: 'Скидка' },
  { category: null, amount: 50, quantity: null, active: null, comment: null },
];

const clone = <T>(value: T): T => structuredClone(value);

describe('applyFilters', () => {
  it('filters books by exact category and does not mutate rows', () => {
    const snapshot = clone(sourceRows);
    const filtered = applyFilters(sourceRows, [{ column: 'category', operator: 'eq', value: 'книги' }]);
    expect(filtered.map(row => row.amount)).toEqual([100, 300]);
    expect(filtered[0]).not.toBe(sourceRows[0]);
    expect(sourceRows).toEqual(snapshot);
  });

  it('matches contains case-insensitively and rejects non-string cells', () => {
    const comments = applyFilters(sourceRows, [{ column: 'comment', operator: 'contains', value: 'ПОДАР' }]);
    expect(comments.map(row => row.category)).toEqual(['книги']);
    const categories = applyFilters(sourceRows, [{ column: 'category', operator: 'contains', value: 'КНИ' }]);
    expect(categories).toHaveLength(2);
    expect(applyFilters(sourceRows, [{ column: 'amount', operator: 'contains', value: '2' }])).toEqual([]);
  });

  it('applies numeric gte/lte and excludes nulls and booleans', () => {
    const atLeast = applyFilters(sourceRows, [{ column: 'amount', operator: 'gte', value: 200 }]);
    expect(atLeast.map(row => row.amount)).toEqual([200, 300]);
    const atMost = applyFilters(sourceRows, [{ column: 'amount', operator: 'lte', value: 100 }]);
    expect(atMost.map(row => row.amount)).toEqual([100, 50]);
    expect(applyFilters(sourceRows, [{ column: 'active', operator: 'gte', value: 0 }])).toEqual([]);
    expect(applyFilters(sourceRows, [{ column: 'amount', operator: 'gte', value: '200' as unknown as number }])).toEqual([]);
  });

  it('uses type-strict equality and supports null equality at runtime', () => {
    expect(applyFilters(sourceRows, [{ column: 'active', operator: 'eq', value: true }])).toHaveLength(2);
    expect(applyFilters(sourceRows, [{ column: 'active', operator: 'eq', value: 1 }])).toEqual([]);
    const nullComments = applyFilters(sourceRows, [
      { column: 'comment', operator: 'eq', value: null as unknown as string },
    ]);
    expect(nullComments).toHaveLength(2);
  });

  it('skips a filter on a missing column and keeps other filters active', () => {
    expect(applyFilters(sourceRows, [{ column: 'missing', operator: 'eq', value: 'x' }])).toEqual(sourceRows);
    const combined = applyFilters(sourceRows, [
      { column: 'missing', operator: 'gte', value: 'x' as unknown as number },
      { column: 'category', operator: 'eq', value: 'книги' },
    ]);
    expect(combined).toHaveLength(2);
  });
});

describe('applyWhatIf', () => {
  it('supports multiply, add, subtract and divide without mutating the source', () => {
    const rows: DataExplorerRow[] = [
      { key: 'a', amount: 100 },
      { key: 'b', amount: null },
      { key: 'c', amount: '50' },
      { key: 'd', amount: 20 },
    ];
    const snapshot = clone(rows);
    expect(applyWhatIf(rows, { column: 'amount', operation: 'multiply', value: 2 }).map(row => row.amount))
      .toEqual([200, null, '50', 40]);
    expect(applyWhatIf(rows, { column: 'amount', operation: 'add', value: 5 }).map(row => row.amount))
      .toEqual([105, null, '50', 25]);
    expect(applyWhatIf(rows, { column: 'amount', operation: 'subtract', value: 5 }).map(row => row.amount))
      .toEqual([95, null, '50', 15]);
    expect(applyWhatIf(rows, { column: 'amount', operation: 'divide', value: 4 }).map(row => row.amount))
      .toEqual([25, null, '50', 5]);
    expect(rows).toEqual(snapshot);
  });

  it('ignores non-numeric parameters, non-numeric columns and division by zero', () => {
    const snapshot = clone(sourceRows);
    expect(applyWhatIf(sourceRows, { column: 'amount', operation: 'multiply', value: '1.1' as unknown as number }))
      .toEqual(sourceRows);
    expect(applyWhatIf(sourceRows, { column: 'category', operation: 'multiply', value: 2 }))
      .toEqual(sourceRows);
    expect(applyWhatIf(sourceRows, { column: 'amount', operation: 'divide', value: 0 }))
      .toEqual(sourceRows);
    expect(applyWhatIf(sourceRows, { column: 'amount', operation: 'multiply', value: Number.NaN }))
      .toEqual(sourceRows);
    expect(sourceRows).toEqual(snapshot);
  });

  it('keeps cells unchanged when the result would not be finite', () => {
    const rows = [{ amount: 1e308 }];
    const result = applyWhatIf(rows, { column: 'amount', operation: 'multiply', value: 1e308 });
    expect(result[0].amount).toBe(1e308);
  });
});

describe('computeDashboard', () => {
  it('reproduces the acceptance fixture: books filter, amount * 1.1, sum 400 -> 440', () => {
    const result = computeDashboard(sourceRows, {
      filters: [{ column: 'category', operator: 'eq', value: 'книги' }],
      group_by: 'category',
      what_if: { column: 'amount', operation: 'multiply', value: 1.1 },
    });
    expect(result.aggregates.count).toBe(2);
    expect(result.aggregates.sums).toEqual({ amount: 440, quantity: 6 });
    expect(result.aggregates.groups).toEqual([
      { value: 'книги', count: 2, sums: { amount: 440, quantity: 6 } },
    ]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].amount).toBeCloseTo(110, 10);
    expect(result.rows[1].amount).toBeCloseTo(330, 10);
  });

  it('leaves source rows and configuration unchanged after the full pipeline', () => {
    const rows = clone(sourceRows);
    const config: DataExplorerConfig = {
      filters: [{ column: 'category', operator: 'contains', value: 'КНИ' }],
      group_by: 'category',
      what_if: { column: 'amount', operation: 'multiply', value: 1.1 },
    };
    const configSnapshot = clone(config);
    const result = computeDashboard(rows, config);
    expect(result.rows[0]).not.toBe(rows[0]);
    expect(rows).toEqual(sourceRows);
    expect(config).toEqual(configSnapshot);
  });

  it('applies filters to source values before what-if', () => {
    const result = computeDashboard(sourceRows, {
      filters: [{ column: 'amount', operator: 'gte', value: 300 }],
      group_by: null,
      what_if: { column: 'amount', operation: 'multiply', value: 2 },
    });
    expect(result.rows.map(row => row.amount)).toEqual([600]);
  });

  it('returns totals without groups and handles an empty filtered result', () => {
    const totals = computeDashboard(sourceRows, { filters: [], group_by: null, what_if: null });
    expect(totals.aggregates).toEqual({ count: 5, sums: { amount: 650, quantity: 14 }, groups: [] });
    expect(totals.rows).toEqual(sourceRows);

    const empty = computeDashboard(sourceRows, {
      filters: [{ column: 'category', operator: 'eq', value: 'нет такой категории' }],
      group_by: 'category',
      what_if: null,
    });
    expect(empty.rows).toEqual([]);
    expect(empty.aggregates).toEqual({ count: 0, sums: { amount: 0, quantity: 0 }, groups: [] });
  });

  it('handles an empty dataset', () => {
    expect(computeDashboard([], { filters: [], group_by: null, what_if: null }))
      .toEqual({ rows: [], aggregates: { count: 0, sums: {}, groups: [] } });
  });
});

describe('groupAndAggregate', () => {
  it('counts all rows, ignores nulls in sums and sorts groups deterministically', () => {
    const aggregates = groupAndAggregate(sourceRows, 'category', ['amount', 'quantity']);
    expect(aggregates.count).toBe(5);
    expect(aggregates.sums).toEqual({ amount: 650, quantity: 14 });
    expect(aggregates.groups).toEqual([
      { value: 'книги', count: 2, sums: { amount: 400, quantity: 6 } },
      { value: 'курсы', count: 2, sums: { amount: 200, quantity: 8 } },
      { value: null, count: 1, sums: { amount: 50, quantity: 0 } },
    ]);
    expect(groupAndAggregate([...sourceRows].reverse(), 'category', ['amount', 'quantity']))
      .toEqual(aggregates);
  });

  it('keeps boolean, number, string and null group values distinct', () => {
    const rows: DataExplorerRow[] = [
      { group: true, value: 1 },
      { group: 1, value: 2 },
      { group: '1', value: 3 },
      { group: null, value: 4 },
      { group: false, value: 5 },
    ];
    const aggregates = groupAndAggregate(rows, 'group', ['value']);
    expect(aggregates.groups.map(group => group.value)).toEqual([false, true, 1, '1', null]);
    expect(aggregates.groups.map(group => group.count)).toEqual([1, 1, 1, 1, 1]);
    expect(aggregates.groups.map(group => group.sums.value)).toEqual([5, 1, 2, 3, 4]);
  });

  it('rounds sums to six decimal places', () => {
    const rows: DataExplorerRow[] = [
      { group: 'a', value: 0.1 },
      { group: 'a', value: 0.2 },
      { group: 'b', value: 1.2345674 },
      { group: 'b', value: 1.2345674 },
      { group: 'c', value: -1.2345674 },
      { group: 'c', value: -0.0000004 },
    ];
    const aggregates = groupAndAggregate(rows, 'group', ['value']);
    expect(aggregates.groups.map(group => group.sums.value)).toEqual([0.3, 2.469135, -1.234568]);
    expect(aggregates.sums.value).toBe(1.534567);
  });

  it('returns zero sums for numeric columns even when there are no rows', () => {
    expect(groupAndAggregate([], 'category', ['amount']))
      .toEqual({ count: 0, sums: { amount: 0 }, groups: [] });
  });
});

describe('renderer helpers', () => {
  it('formats scalars and builds a string table', () => {
    expect(formatScalar(null)).toBe('');
    expect(formatScalar(undefined)).toBe('');
    expect(formatScalar(true)).toBe('true');
    expect(formatScalar(false)).toBe('false');
    expect(formatScalar(2.0)).toBe('2');
    expect(formatScalar(-1.5)).toBe('-1.5');
    expect(formatScalar('text')).toBe('text');

    const table = toRendererTable(sourceRows, ['category', 'amount', 'quantity', 'active', 'comment']);
    expect(table.columns).toEqual(['category', 'amount', 'quantity', 'active', 'comment']);
    expect(table.rows[0]).toEqual(['книги', '100', '2', 'true', 'Новинка']);
    expect(table.rows[1]).toEqual(['курсы', '200', '3', 'false', '']);
    expect(table.rows[4]).toEqual(['', '50', '', '', '']);

    const metadataTable = toRendererTable(
      [{ amount: 2 }],
      [{ name: 'amount', type: 'number', nullable: false }],
    );
    expect(metadataTable).toEqual({ columns: ['amount'], rows: [['2']] });
  });

  it('builds chart props for a numeric column that pass renderer validation', () => {
    const aggregates = groupAndAggregate(sourceRows, 'category', ['amount', 'quantity']);
    const chart = toRendererChart(aggregates, 'amount');
    expect(chart).toEqual({
      title: 'Суммы по группам',
      values: [
        { label: 'книги', value: 400 },
        { label: 'курсы', value: 200 },
        { label: '', value: 50 },
      ],
    });
    expect(toRendererChart(aggregates)).toEqual(chart);

    const inspection = inspectSchema({
      schema_version: '1.0',
      app_id: 'explorer',
      nodes: [{ component_type: 'chart', props: chart }],
    });
    expect(inspection).toEqual({ valid: true, errors: [] });
  });

  it('clamps chart values to the renderer range and falls back to counts', () => {
    const clamped = toRendererChart({
      count: 2,
      sums: { value: 2_000_000_000 },
      groups: [
        { value: 'negative', count: 1, sums: { value: -5 } },
        { value: 'huge', count: 1, sums: { value: 2_000_000_000 } },
      ],
    }, 'value');
    expect(clamped.values).toEqual([
      { label: 'negative', value: 0 },
      { label: 'huge', value: 1_000_000_000 },
    ]);

    const textOnly = groupAndAggregate([{ name: 'a' }, { name: 'b' }, { name: null }], 'name', []);
    expect(toRendererChart(textOnly).values).toEqual([
      { label: 'a', value: 1 },
      { label: 'b', value: 1 },
      { label: '', value: 1 },
    ]);
  });

  it('returns an empty chart when there are no groups', () => {
    expect(toRendererChart({ count: 3, sums: { amount: 10 }, groups: [] }, 'amount'))
      .toEqual({ title: 'Суммы по группам', values: [] });
  });
});

describe('computed columns', () => {
  const config = (formulas: DataExplorerConfig['formulas']): DataExplorerConfig => ({
    filters: [],
    group_by: null,
    what_if: null,
    formulas,
  });

  it('adds a derived numeric column before filters run', () => {
    const withFormula = computeDashboard(sourceRows, config([
      { name: 'total', text: 'total = amount * quantity' },
    ]));
    expect(withFormula.rows[0]).toMatchObject({ total: 200 });
    expect(withFormula.aggregates.sums.total).toBe(200 + 600 + 1200);
    // Source rows stay untouched.
    expect(sourceRows[0]).not.toHaveProperty('total');
  });

  it('allows filtering and grouping by the derived column', () => {
    const result = computeDashboard(sourceRows, {
      ...config([{ name: 'total', text: 'total = amount * quantity' }]),
      filters: [{ column: 'total', operator: 'gte', value: 500 }],
    });
    expect(result.rows).toHaveLength(2);
  });

  it('skips cells that cannot be evaluated instead of writing zero', () => {
    const result = computeDashboard(sourceRows, config([
      { name: 'ratio', text: 'ratio = amount / missing' },
    ]));
    expect(result.rows.every((row) => !('ratio' in row))).toBe(true);
  });
});
