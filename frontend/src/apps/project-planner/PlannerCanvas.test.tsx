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

  function renderGraph() {
    act(() => {
      root.render(
        <PlannerCanvas
          plan={plan}
          assessment={assessPlan(plan)}
          mode="graph"
          selectedTaskId={null}
          onSelectTask={() => undefined}
          onEditTask={onEditTask}
        />,
      );
    });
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
});
