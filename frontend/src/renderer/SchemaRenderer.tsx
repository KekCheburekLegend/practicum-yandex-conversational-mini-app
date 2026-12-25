import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { inspectSchema, type Inspection, type Node, type UISchema } from './schema';
import styles from './renderer.module.css';

export type FormValue = string | number | null;
export type UIAction = { app_id: string; action: string; payload: Record<string, FormValue> };
type Props = { schema: unknown; onAction: (action: UIAction) => void; onInspect?: (inspection: Inspection) => void };
type PrimitiveProps = { node: Node; children?: ReactNode; emit: (action: string, payload: Record<string, FormValue>) => void };
type GraphProps = Extract<Node, { component_type: 'graph' }>['props'];
type PositionedGraphNode = GraphProps['nodes'][number] & { cx: number; cy: number };

const FormFields = createContext<((name: string, value: FormValue) => void) | null>(null);
const GRAPH_NODE_WIDTH = 120;
const GRAPH_NODE_HEIGHT = 44;
const GRAPH_GAP_X = 36;
const GRAPH_GAP_Y = 32;
const GRAPH_PADDING = 24;

function truncateLabel(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

// Coordinates are node centers. A partial or missing layout falls back to a deterministic grid.
function layoutGraph(nodes: GraphProps['nodes']): PositionedGraphNode[] {
  if (nodes.every(node => node.x !== undefined && node.y !== undefined)) {
    return nodes.map(node => ({ ...node, cx: node.x ?? 0, cy: node.y ?? 0 }));
  }
  const columns = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(nodes.length))));
  return nodes.map((node, index) => ({
    ...node,
    cx: GRAPH_PADDING + GRAPH_NODE_WIDTH / 2 + (index % columns) * (GRAPH_NODE_WIDTH + GRAPH_GAP_X),
    cy: GRAPH_PADDING + GRAPH_NODE_HEIGHT / 2 + Math.floor(index / columns) * (GRAPH_NODE_HEIGHT + GRAPH_GAP_Y),
  }));
}

function graphViewBox(layout: PositionedGraphNode[]) {
  if (layout.length === 0) return { x: 0, y: 0, width: 320, height: 160 };
  const minX = Math.min(...layout.map(node => node.cx)) - GRAPH_NODE_WIDTH / 2 - GRAPH_PADDING;
  const maxX = Math.max(...layout.map(node => node.cx)) + GRAPH_NODE_WIDTH / 2 + GRAPH_PADDING;
  const minY = Math.min(...layout.map(node => node.cy)) - GRAPH_NODE_HEIGHT / 2 - GRAPH_PADDING;
  const maxY = Math.max(...layout.map(node => node.cy)) + GRAPH_NODE_HEIGHT / 2 + GRAPH_PADDING;
  return { x: minX, y: minY, width: Math.max(maxX - minX, 1), height: Math.max(maxY - minY, 1) };
}

// A `value` preselected by the host (e.g. the link clicked on a graph) is the
// form's starting value; the select stays uncontrolled so picking works.
function Filter({ node, emit }: PrimitiveProps) {
  const setField = useContext(FormFields);
  const initial = node.component_type === 'filter' ? node.props.value : undefined;
  const fieldName = node.component_type === 'filter'
    ? node.props.name ?? node.props.action
    : '';
  const selected = useRef(initial);
  const selectRef = useRef<HTMLSelectElement>(null);
  // Keep the visible value in sync when the host preselects something else
  // (e.g. "Подтвердить" on another card while this form is already open).
  useEffect(() => {
    if (initial === undefined) return;
    selected.current = initial;
    setField?.(fieldName, initial);
    if (selectRef.current) selectRef.current.value = initial;
  }, [initial, fieldName, setField]);
  if (node.component_type !== 'filter') return null;
  return <label className={styles.field}>
    {node.props.label}<select ref={selectRef} defaultValue={selected.current ?? ''} onChange={event => {
      setField?.(node.props.name ?? node.props.action, event.target.value);
      emit(node.props.action, { value: event.target.value });
    }}>
      <option value="" disabled>Выберите значение</option>{node.props.options.map((option, i) => <option key={i}>{option}</option>)}
    </select></label>;
}

// Number inputs keep their raw text so intermediate states stay editable; the
// payload gets a finite number, or null when the field is empty/incomplete.
function parseInputValue(type: 'text' | 'number', value: string): FormValue {
  if (type === 'text') return value;
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function Input({ node }: PrimitiveProps) {
  const setField = useContext(FormFields);
  const isInput = node.component_type === 'input';
  const fieldName = isInput ? node.props.name : '';
  const fieldType = isInput ? node.props.type : 'text';
  const initialValue = isInput ? node.props.value : undefined;
  const [value, setValue] = useState(() => initialValue !== undefined ? String(initialValue) : '');
  // A host preselect (claim picked on a card) can change while the form is
  // open; mirror it into the field instead of keeping the old text.
  useEffect(() => {
    if (initialValue !== undefined) setValue(String(initialValue));
  }, [initialValue]);
  useEffect(() => {
    if (isInput && setField) setField(fieldName, parseInputValue(fieldType, value));
  }, [isInput, setField, fieldName, fieldType, value]);
  if (!isInput) return null;
  return <label className={styles.field}>
    {node.props.label}
    <input type={node.props.type} name={node.props.name} value={value}
      autoComplete="off"
      inputMode={node.props.type === 'number' ? 'decimal' : undefined}
      spellCheck={false}
      placeholder={node.props.placeholder} min={node.props.min} max={node.props.max}
      step={node.props.step} required={node.props.required}
      onChange={event => setValue(event.target.value)} />
  </label>;
}

function Form({ node, children, emit }: PrimitiveProps) {
  const fields = useRef<Record<string, FormValue>>(Object.create(null));
  // Stable identity matters: a fresh function on every render re-ran the
  // filter sync effect, which reset the user's choice to the preselected value.
  const setField = useMemo(() => (name: string, value: FormValue) => {
    fields.current[name] = value;
  }, []);
  if (node.component_type !== 'form') return null;
  return <FormFields.Provider value={setField}>
    <section
      role="group"
      aria-label={node.props.label}
      className={styles.card}
      data-action={node.props.action}
    >{children}
      <button type="button" onClick={() => emit(node.props.action, { ...fields.current })}>{node.props.label}</button>
    </section>
  </FormFields.Provider>;
}

function GraphNode({ node }: PrimitiveProps) {
  if (node.component_type !== 'graph') return null;
  const { title, nodes, edges } = node.props;
  if (nodes.length === 0) return <figure className={styles.graph}>
    {title && <figcaption>{title}</figcaption>}
    <p className={styles.graphEmpty}>Нет узлов для отображения</p>
  </figure>;
  const layout = layoutGraph(nodes);
  const positions = new Map(layout.map(node => [node.id, node]));
  const viewBox = graphViewBox(layout);
  return <figure className={styles.graph}>
    {title && <figcaption>{title}</figcaption>}
    <svg className={styles.graphCanvas} viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
      style={{ maxWidth: viewBox.width }} role="img" aria-label={title || 'Граф зависимостей'}>
      <g>{edges.map((edge, index) => {
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        if (!from || !to) return null;
        return <g key={index}>
          <line className={styles.graphEdge} x1={from.cx} y1={from.cy} x2={to.cx} y2={to.cy} />
          {edge.label && <text className={styles.graphEdgeLabel} x={(from.cx + to.cx) / 2} y={(from.cy + to.cy) / 2 - 6}
            textAnchor="middle"><title>{edge.label}</title>{truncateLabel(edge.label, 22)}</text>}
        </g>;
      })}</g>
      <g>{layout.map(item => {
        const className = [styles.graphNode, item.critical ? styles.graphCritical : '', item.conflict ? styles.graphConflict : '']
          .filter(Boolean).join(' ');
        return <g key={item.id} className={className}>
          <title>{item.label}</title>
          <rect x={item.cx - GRAPH_NODE_WIDTH / 2} y={item.cy - GRAPH_NODE_HEIGHT / 2}
            width={GRAPH_NODE_WIDTH} height={GRAPH_NODE_HEIGHT} rx={10} />
          <text x={item.cx} y={item.cy} textAnchor="middle" dominantBaseline="central">{truncateLabel(item.label, 18)}</text>
        </g>;
      })}</g>
    </svg>
  </figure>;
}

const registry = {
  text: ({ node }: PrimitiveProps) => node.component_type === 'text' && <p>{node.props.text}</p>,
  card: ({ node, children }: PrimitiveProps) => node.component_type === 'card' &&
    <section className={styles.card}><h3>{node.props.title}</h3>{children}</section>,
  table: ({ node }: PrimitiveProps) => node.component_type === 'table' &&
    <div className={styles.table}><table><thead><tr>{node.props.columns.map((column, i) => <th key={i}>{column}</th>)}</tr></thead>
      <tbody>{node.props.rows.map((row, i) => <tr key={i}>{node.props.columns.map((_, j) => <td key={j}>{row[j] ?? ''}</td>)}</tr>)}</tbody></table></div>,
  chart: ({ node }: PrimitiveProps) => node.component_type === 'chart' && <figure className={styles.chart}>
    <figcaption>{node.props.title}</figcaption>{node.props.values.map((item, i) => <div key={i}>
      <span>{item.label}</span><meter min={0} max={Math.max(1, ...node.props.values.map(entry => entry.value))} value={item.value} />
      <span>{item.value}</span></div>)}</figure>,
  filter: Filter,
  input: Input,
  form: Form,
  timeline: ({ node }: PrimitiveProps) => node.component_type === 'timeline' && <ol>
    {node.props.items.map((item, i) => <li key={i}><strong>{item.date}</strong> — {item.text}</li>)}</ol>,
  graph: GraphNode,
  'source-link': ({ node }: PrimitiveProps) => node.component_type === 'source-link' &&
    <a href={node.props.href} target="_blank" rel="noopener noreferrer">{node.props.label} ↗</a>,
};

export function SchemaRenderer({ schema, onAction, onInspect }: Props) {
  const inspection = useMemo(() => inspectSchema(schema), [schema]);
  const schemaKey = useMemo(() => inspection.valid ? JSON.stringify(schema) : '', [schema, inspection]);
  useEffect(() => { onInspect?.(inspection); }, [inspection, onInspect]);
  if (!inspection.valid) return <div role="alert">Не удалось открыть интерфейс. Ошибки схемы доступны в Inspect.</div>;
  const validated = schema as UISchema;
  const emit = (action: string, payload: Record<string, FormValue>) => onAction({ app_id: validated.app_id, action, payload });
  function render(node: Node, index: number): ReactNode {
    const Component = registry[node.component_type];
    return <Component key={index} node={node} emit={emit}>{'nodes' in node && node.nodes.map(render)}</Component>;
  }
  return <div key={schemaKey} className={styles.renderer}>{validated.nodes.map(render)}</div>;
}

export function SchemaPlayground({ schema }: { schema: UISchema }) {
  const [inspection, setInspection] = useState<Inspection>({ valid: true, errors: [] });
  const [lastAction, setLastAction] = useState<UIAction | null>(null);
  const [input, setInput] = useState('');
  const [customSchema, setCustomSchema] = useState<unknown>(undefined);
  const [parseError, setParseError] = useState('');
  function apply(event: FormEvent) {
    event.preventDefault();
    try { setCustomSchema(JSON.parse(input)); setParseError(''); }
    catch { setParseError('Некорректный JSON'); }
  }
  return <>
    <SchemaRenderer schema={customSchema === undefined ? schema : customSchema} onInspect={setInspection} onAction={setLastAction} />
    <details className={styles.inspect}><summary>Inspect</summary>
      <p role="status">{inspection.valid ? 'Схема валидна' : 'Схема отклонена'}</p>
      <ul>{inspection.errors.map((error, i) => <li key={i}>{error.path} — {error.message}</li>)}</ul>
      {lastAction && <pre aria-label="Последнее действие">{JSON.stringify(lastAction, null, 2)}</pre>}
      <form onSubmit={apply}><label>Проверить UI-схему<textarea value={input} onChange={event => setInput(event.target.value)} maxLength={100000} rows={6} /></label>
        <button type="submit">Применить схему</button><button type="button" onClick={() => { setCustomSchema(undefined); setParseError(''); setLastAction(null); }}>Сбросить</button>
      </form>{parseError && <p role="alert">{parseError}</p>}
    </details>
  </>;
}

