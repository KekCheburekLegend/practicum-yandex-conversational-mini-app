/**
 * Client-side Data Explorer engine.
 *
 * The pipeline mirrors backend/explorer/analysis.py:
 * filters are applied to source values, then what-if is applied to the
 * matching rows, then totals/groups are calculated. The source rows and the
 * configuration are never mutated.
 *
 * Known intentional differences from the backend (kept for a responsive UI):
 * - a filter whose column is absent is skipped instead of rejecting the whole
 *   configuration;
 * - all four what-if operations are supported, while the current backend
 *   model only accepts `multiply`;
 * - groups are sorted deterministically instead of using first-seen order;
 * - sums use regular IEEE-754 addition (the backend uses math.fsum). Both are
 *   rounded to six decimal places, which hides practical differences for the
 *   bounded 5000-row datasets.
 */

export type Scalar = string | number | boolean | null;

import { parseFormula } from './formula';

export type DataExplorerColumn = {
  name: string;
  type: 'number' | 'string' | 'boolean' | 'mixed' | 'empty';
  nullable: boolean;
};

export type DataExplorerRow = Record<string, Scalar>;

export type DataExplorerFilter = {
  column: string;
  operator: 'eq' | 'contains' | 'gte' | 'lte';
  value: string | number | boolean;
};

export type DataExplorerWhatIf = {
  column: string;
  operation: 'multiply' | 'add' | 'subtract' | 'divide';
  value: number;
};

export type DataExplorerConfig = {
  filters: DataExplorerFilter[];
  group_by: string | null;
  what_if: DataExplorerWhatIf | null;
  /**
   * Client-side "new column" formulas (`total = price * qty`). They are
   * applied before filters so a derived column can be filtered and grouped.
   * Not part of the backend contract: saving sends the base configuration,
   * and formulas are recomputed locally from the source rows.
   */
  formulas?: DataExplorerComputedColumn[];
};

export type DataExplorerComputedColumn = {
  name: string;
  /** Full formula text, e.g. `total = price * qty`. */
  text: string;
};

export type DataExplorerAggregates = {
  count: number;
  sums: Record<string, number>;
  groups: { value: Scalar; count: number; sums: Record<string, number> }[];
};

const MAX_TEXT = 10_000;
const MAX_CHART_ITEMS = 100;
const MAX_CHART_VALUE = 1_000_000_000;

/** A finite number, excluding booleans (typeof true is not number, but be explicit). */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function copyRow(row: DataExplorerRow): DataExplorerRow {
  return { ...row };
}

/**
 * Type names match the backend's grouping key, so `true` and `1` remain
 * different groups even though JavaScript coerces them in loose comparisons.
 */
function scalarType(value: Scalar): string {
  return value === null ? 'null' : typeof value;
}

function compareScalars(left: Scalar, right: Scalar): number {
  if (left === right) return 0;
  const rank = (value: Scalar) => value === null ? 3 : typeof value === 'boolean' ? 0 : typeof value === 'number' ? 1 : 2;
  const leftRank = rank(left);
  const rightRank = rank(right);
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return Number(left) - Number(right);
  }
  if (typeof left === 'number' && typeof right === 'number') {
    // Map already merges -0 and 0; this keeps the comparator total for others.
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    // Code-unit order is deterministic across browsers and locales.
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return 0;
}

function matchesFilter(
  row: DataExplorerRow,
  filter: DataExplorerFilter,
  derivedColumns: readonly string[] = [],
): boolean {
  // Configurations restored from a different dataset may reference a missing
  // column. The backend rejects them; the interactive client ignores the
  // filter so the rest of the dashboard remains usable. A computed column that
  // is absent for this row, however, means "cannot be compared" and fails.
  if (!Object.hasOwn(row, filter.column)) return !derivedColumns.includes(filter.column);

  const value = row[filter.column];
  switch (filter.operator) {
    case 'eq':
      // Backend equality is type-strict (except int/float, which are the same
      // JavaScript number), and null only equals null.
      if (filter.value === null || value === null) return value === filter.value;
      return typeof value === typeof filter.value && value === filter.value;
    case 'contains':
      return typeof value === 'string' && typeof filter.value === 'string'
        && value.toLowerCase().includes(filter.value.toLowerCase());
    case 'gte':
    case 'lte':
      // Nulls, booleans and strings never satisfy a numeric comparison.
      if (!isFiniteNumber(value) || !isFiniteNumber(filter.value)) return false;
      return filter.operator === 'gte' ? value >= filter.value : value <= filter.value;
    default:
      return false;
  }
}

/**
 * Returns fresh row objects, leaving the input untouched. A missing filter
 * column does not remove rows (the backend rejects such a configuration).
 */
export function applyFilters(
  rows: readonly DataExplorerRow[],
  filters: readonly DataExplorerFilter[],
  derivedColumns: readonly string[] = [],
): DataExplorerRow[] {
  return rows
    .filter(row => filters.every(filter => matchesFilter(row, filter, derivedColumns)))
    .map(copyRow);
}

/**
 * Applies a what-if operation to numeric cells only.
 *
 * - The source rows are copied and never mutated.
 * - Strings, booleans, nulls and missing cells are left as-is.
 * - A non-numeric/non-finite parameter leaves the data unchanged.
 * - Division by zero and any other non-finite result leave that cell
 *   unchanged (the UI must not render Infinity or NaN).
 * - Results are not rounded here; only aggregate sums are rounded to six
 *   decimals, matching the server.
 */
export function applyWhatIf(
  rows: readonly DataExplorerRow[],
  whatIf: DataExplorerWhatIf | null | undefined,
): DataExplorerRow[] {
  const result = rows.map(copyRow);
  if (!whatIf || !isFiniteNumber(whatIf.value)) return result;

  for (const row of result) {
    if (!Object.hasOwn(row, whatIf.column)) continue;
    const current = row[whatIf.column];
    if (!isFiniteNumber(current)) continue;

    let next: number;
    switch (whatIf.operation) {
      case 'multiply':
        next = current * whatIf.value;
        break;
      case 'add':
        next = current + whatIf.value;
        break;
      case 'subtract':
        next = current - whatIf.value;
        break;
      case 'divide':
        // Division by zero produces Infinity/NaN and is ignored below.
        next = current / whatIf.value;
        break;
      default:
        continue;
    }
    if (isFiniteNumber(next)) row[whatIf.column] = next;
  }
  return result;
}

/**
 * Rounds to six decimals and normalizes negative zero. Exact halfway cases can
 * differ from Python's banker's rounding in the last digit; ordinary sums with
 * binary representation noise round identically in practice.
 */
function roundToSix(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function numericColumnsOf(rows: readonly DataExplorerRow[]): string[] {
  const state = new Map<string, { numeric: boolean; hasNumber: boolean }>();
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      let entry = state.get(name);
      if (!entry) {
        entry = { numeric: true, hasNumber: false };
        state.set(name, entry);
      }
      if (value === null) continue;
      if (isFiniteNumber(value)) entry.hasNumber = true;
      else entry.numeric = false;
    }
  }
  return [...state.entries()]
    .filter(([, entry]) => entry.numeric && entry.hasNumber)
    .map(([name]) => name);
}

function emptySums(columns: readonly string[]): Record<string, number> {
  return Object.fromEntries([...new Set(columns)].map(name => [name, 0]));
}

/**
 * Groups rows and calculates counts and per-column sums.
 *
 * Counts include every row (including rows whose group value is null). Sums
 * ignore nulls and non-numeric values. Every supplied numeric column gets a
 * zero sum even when no value is present, as on the server.
 *
 * Group order is deterministic: booleans (false, true), numbers, strings by
 * UTF-16 code unit, then null. The server preserves first-seen order; sorting
 * makes the same input produce a stable chart/table regardless of row order.
 */
export function groupAndAggregate(
  rows: readonly DataExplorerRow[],
  groupBy: string | null,
  numericColumns: readonly string[],
): DataExplorerAggregates {
  const columns = [...new Set(numericColumns)];
  const sums = emptySums(columns);
  for (const row of rows) {
    for (const name of columns) {
      const value = row[name];
      if (isFiniteNumber(value)) sums[name] += value;
    }
  }
  for (const name of columns) sums[name] = roundToSix(sums[name]);

  if (!groupBy) {
    return { count: rows.length, sums, groups: [] };
  }

  type Bucket = { value: Scalar; count: number; sums: Record<string, number> };
  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    // A missing grouping column is represented as null, similar to an empty CSV cell.
    const raw = Object.hasOwn(row, groupBy) ? row[groupBy] : null;
    const value: Scalar = raw === undefined ? null : raw;
    // Prefix by type name so true and 1 are distinct groups, matching Python.
    const key = `${scalarType(value)}:${String(value)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { value, count: 0, sums: emptySums(columns) };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    for (const name of columns) {
      const cell = row[name];
      if (isFiniteNumber(cell)) bucket.sums[name] += cell;
    }
  }

  const groups = [...buckets.values()]
    .sort((left, right) => compareScalars(left.value, right.value))
    .map(group => ({
      value: group.value,
      count: group.count,
      sums: Object.fromEntries(
        columns.map(name => [name, roundToSix(group.sums[name])]),
      ),
    }));
  return { count: rows.length, sums, groups };
}

/**
 * Runs the full pipeline: computed columns -> filters -> what-if -> grouping.
 * Numeric columns are inferred from the original rows (like dataset metadata),
 * so filtered-out rows cannot change the set of reported sums.
 */
export function computeDashboard(
  rows: readonly DataExplorerRow[],
  config: DataExplorerConfig,
): { rows: DataExplorerRow[]; aggregates: DataExplorerAggregates } {
  const filters = config.filters ?? [];
  const withComputed = applyComputedColumns(rows, config.formulas ?? []);
  const semanticColumns = numericColumnsOf(withComputed);
  const filtered = applyFilters(withComputed, filters, (config.formulas ?? []).map((item) => item.name));
  const transformed = applyWhatIf(filtered, config.what_if ?? null);
  const aggregates = groupAndAggregate(transformed, config.group_by ?? null, semanticColumns);
  return { rows: transformed, aggregates };
}

/**
 * Adds derived numeric columns row by row, before filters run. Rows stay
 * immutable; a formula that cannot be evaluated for a row leaves that cell out
 * instead of writing a misleading `0`.
 */
export function applyComputedColumns(
  rows: readonly DataExplorerRow[],
  columns: readonly DataExplorerComputedColumn[],
): DataExplorerRow[] {
  if (columns.length === 0) return rows as DataExplorerRow[];
  // Parse each formula once, not once per row: datasets reach 5000 rows.
  const plans = columns.map((column) => {
    try {
      return { column, plan: parseFormula(column.text) };
    } catch {
      return { column, plan: null };
    }
  });
  return rows.map((row) => {
    const next = copyRow(row);
    for (const { column, plan } of plans) {
      if (!plan) continue;
      const values: Record<string, number> = {};
      for (const [name, cell] of Object.entries(row)) {
        if (isFiniteNumber(cell)) values[name] = cell;
      }
      // A referenced cell that is missing/null keeps the column empty for this
      // row; otherwise the parser would treat it as 0 and invent a value.
      if (plan.variables.some((name) => values[name] === undefined)) continue;
      const value = plan.evaluate(values);
      if (Number.isFinite(value)) next[column.name] = roundToSix(value);
    }
    return next;
  });
}

/** Formats a scalar for the Schema Renderer table. Null/missing cells become "". */
export function formatScalar(value: Scalar | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    // JavaScript stores 2.0 as 2, so integral floats are printed as "2".
    return String(value);
  }
  return value;
}

type ColumnInput = string | DataExplorerColumn;

/**
 * Converts typed rows into the string matrix expected by the `table` node.
 * Accepts either column metadata or plain column names.
 */
export function toRendererTable(
  rows: readonly DataExplorerRow[],
  columns: readonly ColumnInput[],
): { columns: string[]; rows: string[][] } {
  const names = columns.map(column => typeof column === 'string' ? column : column.name);
  return {
    columns: names,
    rows: rows.map(row => names.map(name => formatScalar(row[name]))),
  };
}

function finiteChartValue(value: number): number {
  // Schema Renderer only accepts 0..1e9 in chart props. Clamping keeps the
  // produced schema valid for negative sums and unusually large totals.
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), MAX_CHART_VALUE);
}

/**
 * Builds props for the `chart` node from grouped aggregates.
 *
 * The explicit numeric column wins when present; otherwise the first numeric
 * sum is charted. When there are no numeric columns (or the selected column is
 * missing), group counts are used, like the backend's chart fallback. Groups
 * are limited to 100 and labels to 10 000 characters, matching the renderer.
 */
export function toRendererChart(
  aggregates: DataExplorerAggregates,
  numericColumn?: string,
): { title: string; values: { label: string; value: number }[] } {
  const available = new Set<string>([
    ...Object.keys(aggregates.sums),
    ...aggregates.groups.flatMap(group => Object.keys(group.sums)),
  ]);
  const selected = numericColumn && available.has(numericColumn)
    ? numericColumn
    : [...available][0];

  const values = aggregates.groups.slice(0, MAX_CHART_ITEMS).map(group => {
    let raw: number;
    if (selected) {
      const sum = group.sums[selected];
      raw = isFiniteNumber(sum) ? sum : group.count;
    } else {
      raw = group.count;
    }
    return {
      label: formatScalar(group.value).slice(0, MAX_TEXT),
      value: finiteChartValue(raw),
    };
  });
  return { title: 'Суммы по группам', values };
}
