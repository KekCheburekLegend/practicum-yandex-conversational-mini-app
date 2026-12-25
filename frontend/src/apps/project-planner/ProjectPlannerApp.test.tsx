// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectPlannerSession } from '../../api/types';

vi.mock('../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api')>();
  return {
    ...actual,
    confirmProjectPlanner: vi.fn(),
    createProjectPlannerSession: vi.fn(),
    getProjectPlannerAudit: vi.fn(),
    getProjectPlannerSession: vi.fn(),
    projectPlannerAction: vi.fn(),
    runtimeHandoff: vi.fn(),
  };
});

import { createProjectPlannerSession } from '../../api';
import { toMiniAppSession } from '../types';
import { ProjectPlannerApp } from './ProjectPlannerApp';

const blankView: ProjectPlannerSession = {
  state: {
    session_id: 'session-1',
    app_id: 'project-planner',
    app_version: '1.0.0',
    state_schema_version: '1.0',
    state_version: 1,
    updated_at: '2026-01-01T00:00:00Z',
    payload: { title: 'Новый план', tasks: [], dependencies: [] },
  },
  ui_schema: { schema_version: '1.0', app_id: 'project-planner', nodes: [] },
};

describe('ProjectPlannerApp launch', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSessionChange = vi.fn();
  const onHandoff = vi.fn();
  const onInspect = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderLaunch() {
    act(() => root.render(
      <ProjectPlannerApp
        appId="project-planner"
        conversationId="conversation-1"
        session={null}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />,
    ));
  }

  function renderSession() {
    act(() => root.render(
      <ProjectPlannerApp
        appId="project-planner"
        conversationId="conversation-1"
        session={toMiniAppSession('project-planner', blankView, 'conversation-1')}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />,
    ));
  }

  function button(label: string): HTMLButtonElement {
    const match = [...container.querySelectorAll('button')]
      .find((item) => item.textContent?.trim() === label);
    if (!match) throw new Error(`Кнопка «${label}» не найдена`);
    return match;
  }

  it('launches an empty plan template and forwards the session', async () => {
    vi.mocked(createProjectPlannerSession).mockResolvedValue(blankView);
    renderLaunch();

    await act(async () => {
      button('+ Пустой план').click();
    });

    expect(createProjectPlannerSession).toHaveBeenCalledWith({
      conversation_id: 'conversation-1',
      input: {
        kind: 'structured',
        plan: { title: 'Новый план', tasks: [], dependencies: [] },
      },
    });
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ app_id: 'project-planner', session_id: 'session-1' }),
    );
    expect(container.textContent).toContain('Пустой план создан');
    expect(container.textContent).toContain('План пуст — добавьте первую задачу.');
  });

  it('keeps «Итог в чат» visible next to the actions menu instead of inside it', () => {
    renderSession();

    const handoff = button('Итог в чат');
    expect(handoff.closest('details')).toBeNull();
    expect(handoff.title).toContain('критический путь');
    expect(
      [...container.querySelectorAll('[role="menu"] button')]
        .some((item) => item.textContent?.trim() === 'Итог в чат'),
    ).toBe(false);

    act(() => handoff.click());
    expect(container.querySelector('[data-panel="handoff"]')?.textContent)
      .toContain('Вернуть итог в чат');
  });
});
