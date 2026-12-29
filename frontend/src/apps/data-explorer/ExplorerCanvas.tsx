import { useMemo, useState, type ReactNode, type UIEvent } from 'react';
import type { DataExplorerConfig, DataExplorerWhatIf, Scalar } from '../../engines/dataExplorer';
import type { DataExplorerSchemaView } from './schema';
import type { UIAction } from '../../renderer/SchemaRenderer';
import styles from './explorer-canvas.module.css';

type Props = {
  filename: string;
  view: DataExplorerSchemaView;
  config: DataExplorerConfig;
  mode: 'table' | 'chart';
  onAction: (action: UIAction) => void;
};

const ROW_HEIGHT = 25;
const VIEWPORT_HEIGHT = 384;
const OVERSCAN = 8;

function formatCell(value: Scalar): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/** Compact, locale-aware number formatting for chart read-outs. */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
}

function isNumericColumn(view: DataExplorerSchemaView, column: string): boolean {
  return view.profile.numericColumns.includes(column);
}

/** The numeric column the primary bar chart is drawn from (matches engine order). */
function primaryMetricColumn(view: DataExplorerSchemaView): string | undefined {
  return Object.keys(view.aggregates.sums)[0];
}

function TableGrid({
  view,
  config,
}: {
  view: DataExplorerSchemaView;
  config: DataExplorerConfig;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const total = view.table.rows.length;
  const win = total <= 60;
  const start = win ? 0 : Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = win
    ? total
    : Math.min(total, start + Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2);
  const rows = view.table.rows.slice(start, end);

  function onScroll(event: UIEvent<HTMLDivElement>) {
    setScrollTop(event.currentTarget.scrollTop);
  }

  return (
    <div className={styles.gridFrame}>
      <div className={styles.gridSummary}>
        <span className={styles.dim}>исходные данные не изменяются</span>
        {config.what_if && (
          <span className={styles.whatIfChip}>
            what-if {config.what_if.column} × {config.what_if.value}
          </span>
        )}
      </div>
      <div className={styles.gridScroll} onScroll={onScroll} tabIndex={0} aria-label="Таблица данных">
        <table className={styles.grid}>
          <thead>
            <tr>
              <th scope="col" className={styles.rowNumber}>#</th>
              {view.table.columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  data-numeric={isNumericColumn(view, column) ? 'true' : 'false'}
                  data-active={config.what_if?.column === column ? 'true' : 'false'}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {start > 0 && (
              <tr aria-hidden="true">
                <td colSpan={view.table.columns.length + 1} style={{ height: start * ROW_HEIGHT, padding: 0, border: 0 }} />
              </tr>
            )}
            {rows.map((row, offset) => (
              <tr key={start + offset}>
                <td className={styles.rowNumber}>{start + offset + 1}</td>
                {row.map((cell, columnIndex) => (
                  <td
                    key={columnIndex}
                    data-numeric={isNumericColumn(view, view.table.columns[columnIndex] ?? '') ? 'true' : 'false'}
                    title={cell}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
            {end < total && (
              <tr aria-hidden="true">
                <td colSpan={view.table.columns.length + 1} style={{ height: (total - end) * ROW_HEIGHT, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
        {total === 0 && (
          <p className={styles.empty}>Нет строк, удовлетворяющих выбранным фильтрам.</p>
        )}
      </div>
    </div>
  );
}

function WhatIfSandbox({
  view,
  config,
  onAction,
}: {
  view: DataExplorerSchemaView;
  config: DataExplorerConfig;
  onAction: (action: UIAction) => void;
}) {
  const columns = view.profile.numericColumns;
  const [column, setColumn] = useState(() => config.what_if?.column ?? columns[0] ?? '');
  const [multiplier, setMultiplier] = useState(String(config.what_if?.value ?? 1));
  const [error, setError] = useState<string | null>(null);

  if (columns.length === 0) {
    return (
      <section className={styles.sandbox} aria-label="What-if">
        <span className={styles.sandboxTitle}>What-if sandbox</span>
        <p className={styles.dim}>Числовых колонок нет — сценарий недоступен.</p>
      </section>
    );
  }

  const value = Number(multiplier);
  const valid = Number.isFinite(value) && value >= -1000 && value <= 1000;

  function apply() {
    if (!valid) {
      setError('Множитель должен быть числом от -1000 до 1000.');
      return;
    }
    setError(null);
    onAction({
      action: 'apply_what_if',
      app_id: 'data-explorer',
      payload: { what_if_column: column, multiplier: value },
    });
  }

  function clear() {
    setError(null);
    onAction({ action: 'canvas_clear_what_if', app_id: 'data-explorer', payload: {} });
  }

  return (
    <section className={styles.sandbox} aria-label="What-if">
      <header className={styles.sandboxHead}>
        <span className={styles.sandboxTitle}>What-if sandbox</span>
        <span className={styles.dim}>предпросмотр</span>
      </header>
      <div className={styles.chips} role="group" aria-label="Числовая колонка">
        {columns.slice(0, 8).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={column === name}
            onClick={() => setColumn(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className={styles.sandboxControls}>
        <label>
          Множитель
          <input
            type="number"
            step="0.1"
            min="-1000"
            max="1000"
            value={multiplier}
            onChange={(event) => setMultiplier(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                apply();
              }
            }}
          />
        </label>
        <button type="button" className={styles.applyButton} onClick={apply}>
          Применить сценарий
        </button>
        <button type="button" onClick={clear} disabled={!config.what_if}>
          Сбросить What-If
        </button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </section>
  );
}

/* -------------------------------------------------------------------------
 * Charts. Each panel is derived from the same aggregates/rows the table uses,
 * so every view stays consistent with the active filters, grouping and what-if.
 * ---------------------------------------------------------------------- */

function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.chartPanel}>
      <header className={styles.sandboxHead}>
        <span className={styles.sandboxTitle}>{title}</span>
        <span className={styles.dim}>{hint}</span>
      </header>
      {children}
    </section>
  );
}

/** Horizontal bars of grouped sums — the original single chart. */
function GroupSumsChart({ view }: { view: DataExplorerSchemaView }) {
  const values = view.chart.values;
  const max = Math.max(1, ...values.map((item) => Math.abs(item.value)));
  return (
    <Panel title={view.chart.title || 'Суммы по группам'} hint="grouped aggregates">
      {values.length === 0 ? (
        <p className={styles.empty}>
          Выберите группировку, чтобы увидеть суммы по группам.
        </p>
      ) : (
        <ol className={styles.bars}>
          {values.map((item) => (
            <li key={item.label}>
              <span className={styles.barLabel} title={item.label}>{item.label}</span>
              <span className={styles.barTrack}>
                <span
                  className={styles.barFill}
                  data-negative={item.value < 0 ? 'true' : 'false'}
                  style={{ width: `${Math.max(2, (Math.abs(item.value) / max) * 100)}%` }}
                />
              </span>
              <span className={styles.barValue}>{formatNumber(item.value)}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

/** Share of each group in the total, as a 100% stacked bar plus a legend. */
function GroupShareChart({ view }: { view: DataExplorerSchemaView }) {
  const values = view.chart.values.filter((item) => Number.isFinite(item.value));
  const total = values.reduce((sum, item) => sum + Math.abs(item.value), 0);
  return (
    <Panel title="Доли групп" hint="share of total">
      {values.length === 0 || total === 0 ? (
        <p className={styles.empty}>Нет данных для долей групп.</p>
      ) : (
        <>
          <div
            className={styles.shareBar}
            role="img"
            aria-label={`Доли групп: ${values
              .map((item) => `${item.label} ${Math.round((Math.abs(item.value) / total) * 100)}%`)
              .join(', ')}`}
          >
            {values.map((item, index) => (
              <span
                key={item.label}
                className={styles.shareSegment}
                style={{ flexGrow: Math.max(Math.abs(item.value), 0.0001), opacity: 1 - Math.min(index * 0.12, 0.6) }}
                title={`${item.label}: ${formatNumber(item.value)}`}
              />
            ))}
          </div>
          <ul className={styles.shareLegend}>
            {values.map((item, index) => (
              <li key={item.label}>
                <span
                  className={styles.shareSwatch}
                  style={{ opacity: 1 - Math.min(index * 0.12, 0.6) }}
                />
                <span className={styles.shareName} title={item.label}>{item.label}</span>
                <span className={styles.sharePct}>{Math.round((Math.abs(item.value) / total) * 100)}%</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

/** Histogram of one numeric column across the currently displayed rows. */
function DistributionChart({ view }: { view: DataExplorerSchemaView }) {
  const numeric = view.profile.numericColumns;
  const [selected, setSelected] = useState(() => numeric[0] ?? '');
  const column = numeric.includes(selected) ? selected : numeric[0] ?? '';

  const histogram = useMemo(() => {
    const raw = column
      ? view.rows
        .map((row) => row[column])
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      : [];
    if (raw.length === 0) return { bins: [] as { from: number; to: number; count: number }[], max: 1 };
    let min = raw[0];
    let max = raw[0];
    for (const value of raw) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (min === max) {
      return { bins: [{ from: min, to: max, count: raw.length }], max: raw.length };
    }
    const binCount = Math.min(10, Math.max(4, Math.round(Math.sqrt(raw.length))));
    const step = (max - min) / binCount;
    const bins = Array.from({ length: binCount }, (_, index) => ({
      from: min + step * index,
      to: min + step * (index + 1),
      count: 0,
    }));
    for (const value of raw) {
      const index = Math.min(binCount - 1, Math.floor((value - min) / step));
      bins[index].count += 1;
    }
    return { bins, max: Math.max(1, ...bins.map((bin) => bin.count)) };
  }, [column, view.rows]);

  if (numeric.length === 0) {
    return (
      <Panel title="Распределение" hint="histogram">
        <p className={styles.empty}>Числовых колонок нет.</p>
      </Panel>
    );
  }

  return (
    <Panel title="Распределение" hint={`гистограмма · ${column}`}>
      <div className={styles.chips} role="group" aria-label="Числовая колонка для гистограммы">
        {numeric.slice(0, 8).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={column === name}
            onClick={() => setSelected(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {histogram.bins.length === 0 ? (
        <p className={styles.empty}>Нет числовых значений в выбранной колонке.</p>
      ) : (
        <div className={styles.histogram} role="img" aria-label={`Гистограмма колонки ${column}`}>
          {histogram.bins.map((bin, index) => (
            <div key={index} className={styles.histColumn} title={`${formatNumber(bin.from)} – ${formatNumber(bin.to)}: ${bin.count}`}>
              <span className={styles.histPlot}>
                <span
                  className={styles.histBar}
                  style={{ height: `${Math.max(3, (bin.count / histogram.max) * 100)}%` }}
                />
              </span>
              <span className={styles.histCount}>{bin.count}</span>
              <span className={styles.histRange}>
                {formatNumber(bin.from)}–{formatNumber(bin.to)}
              </span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/** Average per group for the primary metric (sum ÷ count). */
function AverageChart({ view }: { view: DataExplorerSchemaView }) {
  const column = primaryMetricColumn(view);
  const rows = view.aggregates.groups.map((group) => ({
    label: formatCell(group.value),
    value: column && group.count > 0 ? (group.sums[column] ?? 0) / group.count : 0,
  }));
  const max = Math.max(1, ...rows.map((row) => Math.abs(row.value)));
  return (
    <Panel title="Среднее по группам" hint={column ? `avg ${column}` : 'average'}>
      {rows.length === 0 || !column ? (
        <p className={styles.empty}>Выберите группировку и числовую колонку.</p>
      ) : (
        <ol className={styles.bars}>
          {rows.map((row) => (
            <li key={row.label}>
              <span className={styles.barLabel} title={row.label}>{row.label}</span>
              <span className={styles.barTrack}>
                <span
                  className={styles.barFill}
                  data-negative={row.value < 0 ? 'true' : 'false'}
                  style={{ width: `${Math.max(2, (Math.abs(row.value) / max) * 100)}%` }}
                />
              </span>
              <span className={styles.barValue}>{formatNumber(row.value)}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

/** Reverses a what-if transform to recover the pre-scenario value for one sum. */
function reverseWhatIf(sum: number, count: number, whatIf: DataExplorerWhatIf): number {
  switch (whatIf.operation) {
    case 'multiply':
      return whatIf.value !== 0 ? sum / whatIf.value : sum;
    case 'add':
      return sum - whatIf.value * count;
    case 'subtract':
      return sum + whatIf.value * count;
    case 'divide':
      return whatIf.value !== 0 ? sum * whatIf.value : sum;
    default:
      return sum;
  }
}

/** Before/after grouped sums for the what-if column, only when a scenario is active. */
function WhatIfCompareChart({
  view,
  config,
}: {
  view: DataExplorerSchemaView;
  config: DataExplorerConfig;
}) {
  const whatIf = config.what_if;
  if (!whatIf) return null;
  const column = whatIf.column;
  const rows = view.aggregates.groups.map((group) => {
    const after = group.sums[column] ?? 0;
    const before = reverseWhatIf(after, group.count, whatIf);
    return { label: formatCell(group.value), before, after };
  });
  const max = Math.max(1, ...rows.flatMap((row) => [Math.abs(row.before), Math.abs(row.after)]));
  const operationLabel: Record<DataExplorerWhatIf['operation'], string> = {
    multiply: '×',
    add: '+',
    subtract: '−',
    divide: '÷',
  };

  return (
    <Panel
      title="What-if: до и после"
      hint={`${column} ${operationLabel[whatIf.operation]} ${formatNumber(whatIf.value)}`}
    >
      {rows.length === 0 ? (
        <p className={styles.empty}>Нет групп для сравнения.</p>
      ) : (
        <ul className={styles.compareList}>
          {rows.map((row) => {
            const delta = row.before !== 0
              ? ((row.after - row.before) / Math.abs(row.before)) * 100
              : null;
            return (
              <li key={row.label}>
                <span className={styles.barLabel} title={row.label}>{row.label}</span>
                <span className={styles.compareBars}>
                  <span className={styles.compareTrack}>
                    <span
                      className={styles.compareFill}
                      data-kind="before"
                      style={{ width: `${Math.max(1, (Math.abs(row.before) / max) * 100)}%` }}
                    />
                  </span>
                  <span className={styles.compareTrack}>
                    <span
                      className={styles.compareFill}
                      data-kind="after"
                      data-negative={row.after < 0 ? 'true' : 'false'}
                      style={{ width: `${Math.max(1, (Math.abs(row.after) / max) * 100)}%` }}
                    />
                  </span>
                </span>
                <span className={styles.compareValue}>
                  {formatNumber(row.after)}
                  {delta !== null && (
                    <span
                      className={styles.compareDelta}
                      data-tone={delta < 0 ? 'danger' : delta > 0 ? 'success' : undefined}
                    >
                      {delta > 0 ? '+' : ''}{Math.round(delta)}%
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className={styles.compareLegend}>
        <span><i data-kind="before" /> до сценария</span>
        <span><i data-kind="after" /> после сценария</span>
      </div>
    </Panel>
  );
}

function Dashboard({
  view,
  config,
}: {
  view: DataExplorerSchemaView;
  config: DataExplorerConfig;
}) {
  return (
    <div className={styles.dashboard}>
      <GroupSumsChart view={view} />
      <GroupShareChart view={view} />
      <DistributionChart view={view} />
      <AverageChart view={view} />
      <WhatIfCompareChart view={view} config={config} />
    </div>
  );
}

export function ExplorerCanvas({ filename, view, config, mode, onAction }: Props) {
  const numericColumns = view.profile.numericColumns;
  return (
    <section className={styles.canvas} data-mode={mode} aria-label="Data Explorer canvas">
      <header className={styles.canvasHeader}>
        <div>
          <span className={styles.eyebrow}>Data Explorer</span>
          <h2>{filename}</h2>
        </div>
        <dl className={styles.headerStats}>
          <div><dt>Rows</dt><dd>{view.table.rows.length}</dd></div>
          <div><dt>Columns</dt><dd>{view.table.columns.length}</dd></div>
          {numericColumns.length > 0 && (
            <div>
              <dt>Σ {numericColumns[0]}</dt>
              <dd>{formatCell(sumOf(view, numericColumns[0]))}</dd>
            </div>
          )}
          <div><dt>Groups</dt><dd>{view.aggregates.groups.length}</dd></div>
        </dl>
      </header>

      {mode === 'chart' ? (
        <Dashboard view={view} config={config} />
      ) : (
        <>
          <WhatIfSandbox view={view} config={config} onAction={onAction} />
          <TableGrid view={view} config={config} />
        </>
      )}
    </section>
  );
}

/** Sum of one numeric column over the currently filtered rows. */
function sumOf(view: DataExplorerSchemaView, column: string): Scalar {
  const index = view.table.columns.indexOf(column);
  if (index < 0) return null;
  let total = 0;
  for (const row of view.table.rows) {
    const value = row[index];
    if (typeof value === 'number' && Number.isFinite(value)) total += value;
  }
  return total;
}
