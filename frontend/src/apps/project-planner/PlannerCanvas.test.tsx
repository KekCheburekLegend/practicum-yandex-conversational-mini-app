// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assessPlan, type PlannerPlan } from '../../engines/projectPlanner';
import { PlannerCanvas } from './PlannerCanvas';

const plan: PlannerPlan = {
  title: 'Тестовый план',
  tasks: [
    { id: 't1', title: 'Первая', assignee: 'Аня', duration_days: 2 },
    { id: 't2', title: 'Вторая', assignee: 'Борис', duration_days: 1 },
  ],
  dependencies: [],
};

/** jsdom has no PointerEvent; React only reads these fields from the native event. */
function pointer(type: string, x: number, y: number, buttons: number): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

describe('PlannerCanvas graph', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onEditTask = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onEditTask.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderGraph(overrides: {
    onFocusForm?: (target: string) => void;
    onLinkPanel?: (panel: 'add' | 'edit' | 'remove', linkId: string | null) => void;
  } = {}) {
    act(() => {
      root.render(
        <PlannerCanvas
          plan={plan}
          assessment={assessPlan(plan)}
          mode="graph"
          selectedTaskId={null}
          onSelectTask={() => undefined}
          onEditTask={onEditTask}
          {...overrides}
        />,
      );
    });
  }

  function headerButton(label: string): HTMLButtonElement {
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error(`Кнопка «${label}» не найдена`);
    return button;
  }

  function nodeFor(id: string): HTMLButtonElement {
    const node = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.title.startsWith(`${id} `) || button.textContent?.includes(id),
    );
    if (!node) throw new Error(`Узел ${id} не найден`);
    return node;
  }

  it('moves a node and persists the snapped position', () => {
    renderGraph();
    const node = nodeFor('t1');

    act(() => {
      node.dispatchEvent(pointer('pointerdown', 100, 100, 1));
      node.dispatchEvent(pointer('pointermove', 140, 120, 1));
      node.dispatchEvent(pointer('pointermove', 160, 131, 1));
      node.dispatchEvent(pointer('pointerup', 160, 131, 0));
    });

    expect(onEditTask).toHaveBeenCalledWith('t1', { x: 72, y: 62 });
  });

  it('leaves a plain click as a selection, not a move', () => {
    renderGraph();
    const node = nodeFor('t1');

    act(() => {
      node.dispatchEvent(pointer('pointerdown', 100, 100, 1));
      node.dispatchEvent(pointer('pointerup', 100, 100, 0));
      node.click();
    });

    expect(onEditTask).not.toHaveBeenCalled();
  });

  it('opens the add and link forms from the graph header', () => {
    const onFocusForm = vi.fn();
    const onLinkPanel = vi.fn();
    renderGraph({ onFocusForm, onLinkPanel });

    act(() => headerButton('+ Задача').click());
    expect(onFocusForm).toHaveBeenCalledWith('add');

    act(() => headerButton('+ Связь').click());
    expect(onLinkPanel).toHaveBeenCalledWith('add', null);
  });

  it('disables header actions that have no handler instead of ignoring clicks', () => {
    renderGraph();
    // The app always passes the handlers; a bare canvas in a test must not
    // render buttons that look active and silently do nothing.
    expect(headerButton('+ Задача').disabled).toBe(true);
    expect(headerButton('+ Связь').disabled).toBe(true);
  });
});

describe('PlannerCanvas timeline drag', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onBatchEdit = vi.fn();
  const onNotice = vi.fn();
  const linkedPlan: PlannerPlan = {
    ...plan,
    dependencies: [
      {
        id: 'l1',
        from_task_id: 't1',
        to_task_id: 't2',
        relation: 'finish_to_start',
        lag_days: 0,
      },
    ],
  };

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onBatchEdit.mockClear();
    onNotice.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderTimeline(overrides: {
    onFocusForm?: (target: string) => void;
    onLinkPanel?: (panel: 'add' | 'edit' | 'remove', linkId: string | null) => void;
  } = {}) {
    act(() => {
      root.render(
        <PlannerCanvas
          plan={linkedPlan}
          assessment={assessPlan(linkedPlan)}
          mode="timeline"
          selectedTaskId={null}
          onSelectTask={() => undefined}
          onBatchEdit={onBatchEdit}
          onNotice={onNotice}
          {...overrides}
        />,
      );
    });
  }

  function headerButton(label: string): HTMLButtonElement {
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error(`Кнопка «${label}» не найдена`);
    return button;
  }

  function barFor(id: string): HTMLElement {
    const bar = [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
      (element) => element.getAttribute('aria-label')?.startsWith(`${id} · `),
    );
    if (!bar) throw new Error(`Полоса ${id} не найдена`);
    return bar;
  }

  it('moves a bar with a pointer gesture, not a native HTML drag', () => {
    renderTimeline();
    const bar = barFor('t2');
    // A native draggable element shows the browser's ghost copy and steals the
    // pointer gesture, so the bar must stay non-draggable.
    expect(bar.getAttribute('draggable')).not.toBe('true');

    const track = bar.closest('[data-row-task]') as HTMLElement;
    track.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 34, width: 100, height: 34,
      toJSON: () => ({}),
    }) as DOMRect;

    act(() => {
      bar.dispatchEvent(pointer('pointerdown', 10, 10, 1));
      bar.dispatchEvent(pointer('pointermove', 43, 10, 1));
      bar.dispatchEvent(pointer('pointerup', 43, 10, 0));
    });

    expect(onBatchEdit).toHaveBeenCalledOnce();
    const [savedPlan, links] = onBatchEdit.mock.calls[0];
    expect(savedPlan.title).toBe(linkedPlan.title);
    expect(links).toEqual([
      expect.objectContaining({ id: 'l1', lag_days: 1 }),
    ]);
  });

  it('opens add and remove-link forms from the timeline header', () => {
    const onFocusForm = vi.fn();
    const onLinkPanel = vi.fn();
    renderTimeline({ onFocusForm, onLinkPanel });

    act(() => headerButton('+ Задача').click());
    expect(onFocusForm).toHaveBeenCalledWith('add');

    act(() => headerButton('− Связь').click());
    expect(onLinkPanel).toHaveBeenCalledWith('remove', null);
  });
});
