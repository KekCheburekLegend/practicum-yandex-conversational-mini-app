// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchemaRenderer } from './SchemaRenderer';
import type { Node, UISchema } from './schema';

const filter = (action: string): Node => ({ component_type: 'filter', props: { label: action, action, options: ['А', 'Б'] } });
const form = (action: string, nodes: Node[]): Node => ({ component_type: 'form', props: { label: action, action }, nodes });
const schema = (nodes: Node[]): UISchema => ({ schema_version: '1.0', app_id: 'research', nodes });

describe('form payload', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onAction = vi.fn();
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div'); document.body.append(container);
    root = createRoot(container); onAction.mockClear();
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });
  function render(value: UISchema) { act(() => root.render(<SchemaRenderer schema={value} onAction={onAction} />)); }
  function choose(index: number, value: string) {
    const select = container.querySelectorAll('select')[index];
    act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  function submit(index = 0) { act(() => container.querySelectorAll('button')[index].click()); }
  function expectAction(action: string, payload: Record<string, string>) {
    expect(onAction).toHaveBeenLastCalledWith({ app_id: 'research', action, payload });
  }
  it('submits current values through cards and preserves filter events', () => {
    render(schema([form('submit', [filter('status'), { component_type: 'card', props: { title: 'Details' }, nodes: [filter('source')] }])]));
    choose(0, 'А'); choose(1, 'Б'); choose(0, 'Б');
    expectAction('status', { value: 'Б' }); submit(); expectAction('submit', { status: 'Б', source: 'Б' });
  });
  it('isolates sibling and nested forms', () => {
    render(schema([form('outer', [filter('status'), form('inner', [filter('source')])]), form('sibling', [filter('category')])]));
    choose(0, 'А'); choose(1, 'Б'); choose(2, 'Б');
    submit(0); expectAction('inner', { source: 'Б' });
    submit(1); expectAction('outer', { status: 'А' });
    submit(2); expectAction('sibling', { category: 'Б' });
  });
  it('retains values for equivalent schemas and resets on changed schema', () => {
    const first = schema([form('submit', [filter('status')])]); render(first); choose(0, 'А');
    render(structuredClone(first)); submit(); expectAction('submit', { status: 'А' });
    render(schema([form('submit', [filter('category')])])); submit(); expectAction('submit', {});
    expect(container.querySelector('select')?.value).toBe('');
  });
  it('supports empty forms and standalone filters', () => {
    render(schema([form('submit', []), filter('status')]));
    choose(0, 'Б'); expectAction('status', { value: 'Б' }); submit(); expectAction('submit', {});
  });
  it('submits independently named fields sharing an action', () => {
    const namedFilter = (name: string): Node => ({ component_type: 'filter', props: { label: name, name, action: 'change', options: ['А', 'Б'] } });
    render(schema([form('submit', [namedFilter('status'), namedFilter('source')])]));
    choose(0, 'А'); choose(1, 'Б');
    expectAction('change', { value: 'Б' });
    submit(); expectAction('submit', { status: 'А', source: 'Б' });
  });
});
