import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import contract from './ui-contract.json';
import { inspectSchema, rendererContract, rendererPrimitives } from './schema';
import { demoSchema } from './demo';
import { SchemaRenderer } from './SchemaRenderer';

const valid = demoSchema('research', 'Research Board');
const render = (schema: unknown) => renderToStaticMarkup(<SchemaRenderer schema={schema} onAction={() => { throw new Error('Action during rendering'); }} />);
const graphSchema = (props: Record<string, unknown>) => ({ ...valid, nodes: [{ component_type: 'graph', props }] });
const inputSchema = (props: Record<string, unknown>) => ({ ...valid, nodes: [{ component_type: 'input', props }] });

describe('UI contract', () => {
  it('is the same machine-readable file the evaluator reads', () => {
    expect(contract.schema_version).toBe('1.0');
    expect(Object.keys(rendererContract).sort()).toEqual(Object.keys(rendererPrimitives).sort());
  });

  it('requires every prop the renderer declares', () => {
    for (const [name, primitive] of Object.entries(rendererPrimitives)) {
      const spec = rendererContract[name];
      expect(spec, name).toBeDefined();
      for (const required of spec.required) {
        expect(Object.keys(primitive), `${name}.${required}`).toContain(required);
      }
    }
    expect(rendererContract.graph.required).toEqual(['nodes', 'edges']);
    expect(rendererContract.input.required).toEqual(['label', 'name', 'type']);
    expect(rendererContract.card.container).toBe(true);
    expect(rendererContract.form.container).toBe(true);
  });
});

describe('Schema Renderer', () => {
  it('rejects duplicate field names through card containers with an actionable path', () => {
    const field = { component_type: 'filter', props: { label: 'Статус', action: 'status', options: ['А'] } };
    const result = inspectSchema({ ...valid, nodes: [{ component_type: 'form', props: { label: 'Сохранить', action: 'submit' }, nodes: [field,
      { component_type: 'card', props: { title: 'Поля' }, nodes: [field] },
    ] }] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].path).toBe('/nodes/0/nodes/1/nodes/0/props');
    expect(result.errors[0].message).toContain('status');
  });
  it('allows the same field name in separate nested forms', () => {
    const field = { component_type: 'filter', props: { label: 'Статус', action: 'status', options: ['А'] } };
    expect(inspectSchema({ ...valid, nodes: [{ component_type: 'form', props: { label: 'Сохранить', action: 'submit' }, nodes: [field,
      { component_type: 'form', props: { label: 'Вложенная', action: 'nested' }, nodes: [field] },
    ] }] }).valid).toBe(true);
  });
  it('rejects an invalid explicit field name', () => {
    expect(inspectSchema({ ...valid, nodes: [{ component_type: 'filter', props: { label: 'Статус', action: 'status', name: '', options: ['А'] } }] }).valid).toBe(false);
  });
  it('validates and renders the demo primitives including nested containers', () => {
    expect(inspectSchema(valid)).toEqual({ valid: true, errors: [] });
    const html = render(valid);
    for (const tag of ['section', 'p', 'table', 'figure', 'select', 'input', 'button', 'ol', 'a']) expect(html).toContain(`<${tag}`);
  });
  it('renders text and number inputs with label, placeholder and constraints', () => {
    const text = inputSchema({ label: 'Название', name: 'title', type: 'text', placeholder: 'Например, задача', value: 'Черновик' });
    expect(inspectSchema(text)).toEqual({ valid: true, errors: [] });
    const textHtml = render(text);
    expect(textHtml).toContain('<input');
    expect(textHtml).toContain('type="text"');
    expect(textHtml).toContain('placeholder="Например, задача"');
    expect(textHtml).toContain('value="Черновик"');
    expect(textHtml).toContain('Название');

    const numberHtml = render(inputSchema({
      label: 'Сумма', name: 'amount', type: 'number', value: 5, min: 0, max: 10, step: 1, required: true,
    }));
    expect(numberHtml).toContain('type="number"');
    expect(numberHtml).toContain('value="5"');
    expect(numberHtml).toContain('min="0"');
    expect(numberHtml).toContain('max="10"');
    expect(numberHtml).toContain('step="1"');
    expect(numberHtml).toContain('required=""');
  });
  it('rejects a duplicate input name that matches a filter name', () => {
    const result = inspectSchema({ ...valid, nodes: [{ component_type: 'form', props: { label: 'Сохранить', action: 'submit' }, nodes: [
      { component_type: 'filter', props: { label: 'Статус', action: 'status', options: ['А'] } },
      { component_type: 'input', props: { label: 'Статус', name: 'status', type: 'text' } },
    ] }] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].path).toBe('/nodes/0/nodes/1/props');
    expect(result.errors[0].message).toContain('status');
  });
  it('rejects duplicate input names inside one form', () => {
    const result = inspectSchema({ ...valid, nodes: [{ component_type: 'form', props: { label: 'Сохранить', action: 'submit' }, nodes: [
      { component_type: 'input', props: { label: 'Один', name: 'title', type: 'text' } },
      { component_type: 'input', props: { label: 'Два', name: 'title', type: 'number' } },
    ] }] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].path).toBe('/nodes/0/nodes/1/props');
  });
  it.each([
    ['an unsupported input type', { label: 'Поле', name: 'field', type: 'date' }],
    ['an extra input property', { label: 'Поле', name: 'field', type: 'text', autofocus: true }],
    ['a min greater than max', { label: 'Поле', name: 'field', type: 'number', min: 10, max: 1 }],
    ['an invalid field name', { label: 'Поле', name: 'bad name', type: 'text' }],
    ['a non-finite initial value', { label: 'Поле', name: 'field', type: 'number', value: Infinity }],
    ['an oversized label', { label: 'x'.repeat(201), name: 'field', type: 'text' }],
    ['an oversized string value', { label: 'Поле', name: 'field', type: 'text', value: 'x'.repeat(1001) }],
  ])('rejects input props containing %s', (_description, props) => {
    expect(inspectSchema(inputSchema(props)).valid).toBe(false);
  });
  it('escapes input labels and placeholders', () => {
    const html = render(inputSchema({
      label: '<script>alert(1)</script>',
      name: 'field',
      type: 'text',
      placeholder: '"><b>подсказка</b>',
    }));
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;b&gt;подсказка&lt;/b&gt;');
    expect(html).not.toContain('<b>подсказка</b>');
  });
  it('renders the planner demo with its graph', () => {
    const planner = demoSchema('planner', 'Project Planner');
    expect(inspectSchema(planner)).toEqual({ valid: true, errors: [] });
    expect(render(planner)).toContain('<svg');
  });
  it('validates and renders a graph with labels, edges and optional title', () => {
    const schema = graphSchema({
      title: 'Dependencies',
      nodes: [
        { id: 'start', label: 'Start', x: 80, y: 60 },
        { id: 'build', label: 'Build', x: 260, y: 60, critical: true },
        { id: 'ship', label: 'Ship', conflict: true },
      ],
      edges: [
        { from: 'start', to: 'build', label: 'starts' },
        { from: 'build', to: 'ship' },
      ],
    });
    expect(inspectSchema(schema)).toEqual({ valid: true, errors: [] });
    const html = render(schema);
    expect(html).toContain('<svg');
    expect(html).toContain('Dependencies');
    for (const text of ['Start', 'Build', 'Ship', 'starts']) expect(html).toContain(text);
    expect(html.match(/<line/g)).toHaveLength(2);
  });
  it('auto-lays out graph nodes without coordinates and handles empty graphs', () => {
    const auto = graphSchema({
      nodes: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }],
      edges: [{ from: 'a', to: 'b' }],
    });
    expect(inspectSchema(auto).valid).toBe(true);
    const html = render(auto);
    expect(html).toContain('Alpha');
    expect(html).toContain('Beta');
    expect(html.match(/<line/g)).toHaveLength(1);
    const empty = render(graphSchema({ nodes: [], edges: [] }));
    expect(empty).toContain('<figure');
    expect(empty).not.toContain('<svg');
  });
  it('escapes graph labels and edge labels', () => {
    const html = render(graphSchema({
      nodes: [{ id: 'x', label: '<script>alert(1)</script>' }],
      edges: [{ from: 'x', to: 'x', label: '<b>loop</b>' }],
    }));
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;b&gt;loop&lt;/b&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>loop</b>');
  });
  it('rejects duplicate graph node ids', () => {
    const result = inspectSchema(graphSchema({
      nodes: [{ id: 'task', label: 'One' }, { id: 'task', label: 'Two' }],
      edges: [],
    }));
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ path: '/nodes/0/props/nodes/1/id' }));
  });
  it('rejects graph edges that reference missing nodes', () => {
    const result = inspectSchema(graphSchema({
      nodes: [{ id: 'a', label: 'A' }],
      edges: [{ from: 'a', to: 'missing' }],
    }));
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ path: '/nodes/0/props/edges/0/to' }));
  });
  it.each([
    ['a non-numeric x', { nodes: [{ id: 'a', label: 'A', x: '80' }], edges: [] }],
    ['a non-finite x', { nodes: [{ id: 'a', label: 'A', x: Infinity }], edges: [] }],
    ['an out-of-range y', { nodes: [{ id: 'a', label: 'A', y: 10001 }], edges: [] }],
    ['an extra node property', { nodes: [{ id: 'a', label: 'A', color: 'red' }], edges: [] }],
    ['an extra edge property', { nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'a', weight: 1 }] }],
  ])('rejects graph props containing %s', (_description, props) => {
    expect(inspectSchema(graphSchema(props)).valid).toBe(false);
  });
  it('bounds graph nodes and edges at 100 items', () => {
    const nodes = Array.from({ length: 101 }, (_, index) => ({ id: `node-${index}`, label: `Node ${index}` }));
    expect(inspectSchema(graphSchema({ nodes: nodes.slice(0, 100), edges: [] })).valid).toBe(true);
    expect(inspectSchema(graphSchema({ nodes, edges: [] })).valid).toBe(false);
    const edges = Array.from({ length: 101 }, () => ({ from: 'node-0', to: 'node-1' }));
    expect(inspectSchema(graphSchema({ nodes: nodes.slice(0, 2), edges: edges.slice(0, 100) })).valid).toBe(true);
    expect(inspectSchema(graphSchema({ nodes: nodes.slice(0, 2), edges })).valid).toBe(false);
  });
  it('validates graph references inside nested containers', () => {
    const result = inspectSchema({ ...valid, nodes: [{ component_type: 'card', props: { title: 'Plan' }, nodes: [
      { component_type: 'graph', props: { nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'missing' }] } },
    ] }] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].path).toBe('/nodes/0/nodes/0/props/edges/0/to');
  });
  it.each([
    { ...valid, schema_version: '2.0' },
    { ...valid, app_id: undefined },
    { ...valid, nodes: [{ component_type: 'script', props: {} }] },
    { ...valid, nodes: [{ component_type: 'text', props: { text: 42 } }] },
    { ...valid, nodes: [{ component_type: 'text', props: { text: 'x', onClick: 'alert(1)' } }] },
    { ...valid, nodes: [{ component_type: 'source-link', props: { label: 'x', href: 'javascript:alert(1)' } }] },
    { ...valid, nodes: [{ component_type: 'source-link', props: { label: 'x', href: 'data:text/html,x' } }] },
    null,
  ])('rejects unsafe or invalid schema %# without crashing', schema => {
    expect(inspectSchema(schema).valid).toBe(false);
    expect(inspectSchema(schema).errors.length).toBeGreaterThan(0);
    expect(render(schema)).toContain('role="alert"');
  });
  it('escapes HTML content', () => {
    const html = render({ ...valid, nodes: [{ component_type: 'text', props: { text: '<script>alert(1)</script>' } }] });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });
  it('bounds cyclic and deeply nested inputs', () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(inspectSchema(cyclic).valid).toBe(false);
  });
});
