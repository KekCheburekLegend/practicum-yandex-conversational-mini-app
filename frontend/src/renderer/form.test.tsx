// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchemaRenderer } from './SchemaRenderer';
import type { Node, UISchema } from './schema';

type InputProps = Extract<Node, { component_type: 'input' }>['props'];
const filter = (action: string): Node => ({ component_type: 'filter', props: { label: action, action, options: ['А', 'Б'] } });
const input = (name: string, type: 'text' | 'number', props: Partial<InputProps> = {}): Node =>
  ({ component_type: 'input', props: { label: name, name, type, ...props } });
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
  function type(index: number, value: string) {
    const element = container.querySelectorAll('input')[index];
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setValue.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  function expectAction(action: string, payload: Record<string, number | string | null>) {
    expect(onAction).toHaveBeenLastCalledWith({ app_id: 'research', action, payload });
  }
  it('submits text and numeric input values together with filters', () => {
    render(schema([form('submit', [filter('status'), input('title', 'text', { placeholder: 'Название' }), input('amount', 'number')])]));
    choose(0, 'А'); type(0, 'Новый иск'); type(1, '42');
    submit(); expectAction('submit', { status: 'А', title: 'Новый иск', amount: 42 });
  });
  it('includes initial input values and submits an empty number as null', () => {
    render(schema([form('submit', [input('title', 'text', { value: 'Черновик' }), input('amount', 'number', { value: 7 })])]));
    submit(); expectAction('submit', { title: 'Черновик', amount: 7 });
    type(1, ''); submit(); expectAction('submit', { title: 'Черновик', amount: null });
  });
  it('keeps standalone input values local without emitting actions', () => {
    render(schema([input('query', 'text'), form('submit', [filter('status')])]));
    type(0, 'поиск');
    expect(onAction).not.toHaveBeenCalled();
    expect((container.querySelectorAll('input')[0] as HTMLInputElement).value).toBe('поиск');
    choose(0, 'А'); submit(); expectAction('submit', { status: 'А' });
  });
  it('retains input values for equivalent schemas and resets on changed schema', () => {
    const first = schema([form('submit', [input('title', 'text')])]); render(first); type(0, 'Новое');
    render(structuredClone(first)); submit(); expectAction('submit', { title: 'Новое' });
    render(schema([form('submit', [input('comment', 'text')])]));
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('');
    submit(); expectAction('submit', { comment: '' });
  });
  it('isolates input fields between sibling and nested forms', () => {
    render(schema([form('outer', [input('title', 'text'), form('inner', [input('title', 'text')])]), form('sibling', [input('title', 'number')])]));
    type(0, 'Внешний'); type(1, 'Внутренний'); type(2, '3');
    submit(0); expectAction('inner', { title: 'Внутренний' });
    submit(1); expectAction('outer', { title: 'Внешний' });
    submit(2); expectAction('sibling', { title: 3 });
  });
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
  it('keeps a picked value when the host re-renders after an action', () => {
    // The app re-renders on every emitted action (inspection telemetry), so a
    // filter with a host-preselected value must not snap back to it.
    const preselected = (): Node => ({
      component_type: 'filter',
      props: { label: 'После задачи', action: 'pick_from', name: 'from_task_id', options: ['task-1', 'task-2'], value: 'task-2' },
    });
    const value = schema([form('submit', [preselected()])]);
    render(value);
    choose(0, 'task-1');
    render(structuredClone(value));
    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('task-1');
    submit();
    expectAction('submit', { from_task_id: 'task-1' });
  });
});
