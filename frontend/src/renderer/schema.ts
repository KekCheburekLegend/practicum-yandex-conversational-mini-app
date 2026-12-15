import Ajv from 'ajv';
import uiContract from './ui-contract.json';

export type Node =
  | { component_type: 'text'; props: { text: string } }
  | { component_type: 'card'; props: { title: string }; nodes: Node[] }
  | { component_type: 'table'; props: { columns: string[]; rows: string[][] } }
  | { component_type: 'chart'; props: { title: string; values: { label: string; value: number }[] } }
  | { component_type: 'filter'; props: { label: string; options: string[]; action: string; name?: string; value?: string } }
  | { component_type: 'input'; props: {
      label: string;
      name: string;
      type: 'text' | 'number';
      placeholder?: string;
      value?: string | number;
      min?: number;
      max?: number;
      step?: number;
      required?: boolean;
    } }
  | { component_type: 'form'; props: { label: string; action: string }; nodes: Node[] }
  | { component_type: 'timeline'; props: { items: { date: string; text: string }[] } }
  | { component_type: 'graph'; props: {
      title?: string;
      nodes: { id: string; label: string; x?: number; y?: number; critical?: boolean; conflict?: boolean }[];
      edges: { from: string; to: string; label?: string }[];
    } }
  | { component_type: 'source-link'; props: { label: string; href: string } };
export type UISchema = { schema_version: '1.0'; app_id: string; nodes: Node[] };
export type Inspection = { valid: boolean; errors: { path: string; message: string }[] };
const text = { type: 'string', maxLength: 10000 };
const identifier = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[a-zA-Z0-9_.-]+$' };
const stringList = { type: 'array', maxItems: 100, items: text };
const children = { type: 'array', maxItems: 100, items: { $ref: '#/$defs/node' } };
const graphNode = {
  type: 'object', additionalProperties: false, required: ['id', 'label'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 100 },
    label: { type: 'string', minLength: 1, maxLength: 200 },
    x: { type: 'number', minimum: 0, maximum: 10000 },
    y: { type: 'number', minimum: 0, maximum: 10000 },
    critical: { type: 'boolean' },
    conflict: { type: 'boolean' },
  },
};
const graphEdge = {
  type: 'object', additionalProperties: false, required: ['from', 'to'],
  properties: {
    from: { type: 'string', minLength: 1, maxLength: 100 },
    to: { type: 'string', minLength: 1, maxLength: 100 },
    label: { type: 'string', minLength: 1, maxLength: 200 },
  },
};
const inputProps = {
  label: { type: 'string', minLength: 1, maxLength: 200 },
  name: identifier,
  type: { enum: ['text', 'number'] },
  placeholder: { type: 'string', maxLength: 500 },
  value: { anyOf: [{ type: 'string', maxLength: 1000 }, { type: 'number' }] },
  min: { type: 'number' },
  max: { type: 'number' },
  step: { type: 'number' },
  required: { type: 'boolean' },
};
const primitives = {
  text: { text },
  card: { title: text },
  table: { columns: { ...stringList, minItems: 1 }, rows: { type: 'array', maxItems: 1000, items: stringList } },
  chart: { title: text, values: { type: 'array', maxItems: 100, items: {
    type: 'object', additionalProperties: false, required: ['label', 'value'],
    properties: { label: text, value: { type: 'number', minimum: 0, maximum: 1000000000 } },
  } } },
  filter: { label: text, options: { ...stringList, minItems: 1 }, action: identifier },
  input: inputProps,
  form: { label: text, action: identifier },
  timeline: { items: { type: 'array', maxItems: 100, items: {
    type: 'object', additionalProperties: false, required: ['date', 'text'], properties: { date: text, text },
  } } },
  graph: { title: { type: 'string', maxLength: 200 },
    nodes: { type: 'array', maxItems: 100, items: graphNode },
    edges: { type: 'array', maxItems: 100, items: graphEdge } },
  'source-link': { label: text, href: { type: 'string', maxLength: 2000, format: 'safe-url' } },
};
type PrimitiveContract = { required: string[]; container: boolean };
const componentContract = uiContract.components as Record<string, PrimitiveContract>;

/**
 * The machine-readable part of the renderer contract. `scripts/evaluate.py`
 * reads the same `ui-contract.json`, so the evaluator cannot drift from the
 * renderer when a primitive or a required prop changes.
 */
export const rendererContract = componentContract;
export const rendererPrimitives = primitives;

const contract = {
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'app_id', 'nodes'],
  properties: { schema_version: { const: '1.0' }, app_id: identifier, nodes: children },
  $defs: { node: { oneOf: Object.entries(primitives).map(([name, properties]) => {
    const spec = componentContract[name];
    if (!spec) throw new Error(`ui-contract.json is missing component ${name}`);
    return {
      type: 'object', additionalProperties: false,
      required: spec.container ? ['component_type', 'props', 'nodes'] : ['component_type', 'props'],
      properties: {
        component_type: { const: name },
        props: { type: 'object', additionalProperties: false,
          required: [...spec.required],
          properties: name === 'filter'
            ? { ...properties, value: { type: 'string', minLength: 1, maxLength: 200 }, name: identifier }
            : properties },
        ...(spec.container ? { nodes: children } : {}),
      },
    };
  }) } },
};
const ajv = new Ajv({ strict: true, allErrors: false });
ajv.addFormat('safe-url', (value: string) => {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
});
const validate = ajv.compile<UISchema>(contract);

function inspectFields(nodes: Node[], errors: Inspection['errors'], path = '/nodes', fields?: Set<string>) {
  nodes.forEach((node, index) => {
    const nodePath = `${path}/${index}`;
    if (fields && (node.component_type === 'filter' || node.component_type === 'input')) {
      const name = node.component_type === 'input' ? node.props.name : node.props.name ?? node.props.action;
      if (fields.has(name)) errors.push({ path: `${nodePath}/props`, message: `Повторное имя поля формы: ${name}` });
      fields.add(name);
    }
    if ('nodes' in node) inspectFields(node.nodes, errors, `${nodePath}/nodes`, node.component_type === 'form' ? new Set() : fields);
  });
}

// Ajv cannot compare sibling properties, so the input range is checked after structural validation.
function inspectInputs(nodes: Node[], errors: Inspection['errors'], path = '/nodes') {
  nodes.forEach((node, index) => {
    if (node.component_type === 'input' && node.props.min !== undefined && node.props.max !== undefined &&
      node.props.min > node.props.max) {
      errors.push({ path: `${path}/${index}/props/max`, message: 'Минимум поля больше максимума' });
    }
    if ('nodes' in node) inspectInputs(node.nodes, errors, `${path}/${index}/nodes`);
  });
}

// Ajv cannot compare ids across arrays, so graph references are checked after structural validation.
function inspectGraphs(nodes: Node[], errors: Inspection['errors'], path = '/nodes') {
  nodes.forEach((node, index) => {
    const nodePath = `${path}/${index}`;
    if (node.component_type === 'graph') {
      const ids = new Set<string>();
      node.props.nodes.forEach((item, nodeIndex) => {
        if (ids.has(item.id)) {
          errors.push({ path: `${nodePath}/props/nodes/${nodeIndex}/id`, message: `Повторный идентификатор узла графа: ${item.id}` });
        }
        ids.add(item.id);
      });
      node.props.edges.forEach((edge, edgeIndex) => {
        if (!ids.has(edge.from)) {
          errors.push({ path: `${nodePath}/props/edges/${edgeIndex}/from`, message: `Ребро ссылается на отсутствующий узел: ${edge.from}` });
        }
        if (!ids.has(edge.to)) {
          errors.push({ path: `${nodePath}/props/edges/${edgeIndex}/to`, message: `Ребро ссылается на отсутствующий узел: ${edge.to}` });
        }
      });
    }
    if ('nodes' in node) inspectGraphs(node.nodes, errors, `${nodePath}/nodes`);
  });
}

// Bound traversal before Ajv recursion, including cyclic values supplied by callers.
function withinLimits(value: unknown, depth = 0, budget = { remaining: 10000 }): boolean {
  if (depth > 32 || --budget.remaining < 0) return false;
  if (typeof value === 'string') return value.length <= 10000;
  if (value && typeof value === 'object') {
    return Object.values(value).every(child => withinLimits(child, depth + 1, budget));
  }
  return true;
}

export function inspectSchema(value: unknown): Inspection {
  if (!withinLimits(value)) return { valid: false, errors: [{ path: '/', message: 'Превышен размер или глубина схемы' }] };
  if (validate(value)) {
    const errors: Inspection['errors'] = [];
    inspectFields(value.nodes, errors);
    inspectInputs(value.nodes, errors);
    inspectGraphs(value.nodes, errors);
    return { valid: errors.length === 0, errors };
  }
  return { valid: false, errors: (validate.errors ?? []).map(error => ({
    path: error.instancePath || '/', message: error.message ?? 'Невалидная схема',
  })) };
}
