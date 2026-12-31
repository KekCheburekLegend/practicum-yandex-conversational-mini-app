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

import {
  ApiError,
  confirmProjectPlanner,
  createProjectPlannerSession,
  getProjectPlannerSession,
  projectPlannerAction,
} from '../../api';
import { toMiniAppSession, type MiniAppCommand } from '../types';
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

  function appNode(command?: MiniAppCommand, view: ProjectPlannerSession = blankView) {
    return (
      <ProjectPlannerApp
        appId="project-planner"
        conversationId="conversation-1"
        session={toMiniAppSession('project-planner', view, 'conversation-1')}
        command={command}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />
    );
  }

  function renderSession(command?: MiniAppCommand, view: ProjectPlannerSession = blankView) {
    act(() => root.render(appNode(command, view)));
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

  const pendingExportView: ProjectPlannerSession = {
    ...blankView,
    state: { ...blankView.state, state_version: 1 },
    confirmation: {
      id: 'conf-export',
      status: 'pending',
      expected_version: 1,
      operation: { action: 'export' },
    },
  };

  async function triggerExport(view: ProjectPlannerSession = blankView) {
    renderSession(undefined, view);
    await act(async () => {
      root.render(appNode({ id: 1, kind: 'export' }, view));
      await Promise.resolve();
    });
  }

  it('requests export through the confirmation gate and shows the server envelope', async () => {
    const exportedEnvelope = {
      ...blankView.state,
      state_version: 1,
    };
    vi.mocked(projectPlannerAction).mockResolvedValue(pendingExportView);
    vi.mocked(confirmProjectPlanner).mockResolvedValue({
      ...blankView,
      confirmation: {
        id: 'conf-export',
        status: 'executed',
        operation: { action: 'export' },
        export: exportedEnvelope,
      },
    });
    await triggerExport();

    expect(projectPlannerAction).toHaveBeenCalledWith(
      'session-1',
      1,
      { action: 'export' },
    );
    expect(container.textContent).toContain('Подтвердите критическую операцию');
    expect(confirmProjectPlanner).not.toHaveBeenCalled();

    await act(async () => {
      button('Подтвердить').click();
    });

    expect(confirmProjectPlanner).toHaveBeenCalledWith(
      'session-1',
      'conf-export',
      'approve',
      1,
    );
    expect(container.textContent).toContain('Экспорт подтверждён, версия 1.');
    expect(container.textContent).toContain('Новый план');
  });

  it('adopts the server payload after rejecting a pending export', async () => {
    const sessionWithTask: ProjectPlannerSession = {
      ...blankView,
      state: {
        ...blankView.state,
        payload: {
          title: 'Новый план',
          tasks: [{ id: 't1', title: 'Задача из превью', assignee: 'A', duration_days: 1 }],
          dependencies: [],
        },
      },
    };
    vi.mocked(projectPlannerAction).mockResolvedValue({
      ...pendingExportView,
      state: { ...pendingExportView.state, payload: sessionWithTask.state.payload },
    });
    // Server still has the empty plan after rejecting the operation.
    vi.mocked(confirmProjectPlanner).mockResolvedValue({
      ...blankView,
      confirmation: {
        id: 'conf-export',
        status: 'rejected',
        operation: { action: 'export' },
      },
    });
    await triggerExport(sessionWithTask);
    expect(container.textContent).toContain('Задача из превью');

    await act(async () => {
      button('Отклонить').click();
    });

    expect(confirmProjectPlanner).toHaveBeenCalledWith(
      'session-1',
      'conf-export',
      'reject',
      1,
    );
    expect(container.textContent).toContain('Операция отклонена');
    // commitView must use the server payload, not the locally previewed plan.
    expect(container.textContent).not.toContain('Задача из превью');
    expect(container.textContent).toContain('План пуст — добавьте первую задачу.');
  });

  it('reloads the session when a confirmation conflicts with a newer version', async () => {
    const reloadedView: ProjectPlannerSession = {
      ...blankView,
      state: {
        ...blankView.state,
        state_version: 2,
        payload: {
          title: 'Серверный план',
          tasks: [],
          dependencies: [],
        },
      },
    };
    vi.mocked(projectPlannerAction).mockResolvedValue(pendingExportView);
    vi.mocked(confirmProjectPlanner).mockRejectedValue(
      new ApiError(409, 'Конфликт версий'),
    );
    vi.mocked(getProjectPlannerSession).mockResolvedValue(reloadedView);
    await triggerExport();

    await act(async () => {
      button('Подтвердить').click();
    });

    expect(getProjectPlannerSession).toHaveBeenCalledWith('session-1');
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'session-1', state_version: 2 }),
    );
    expect(container.textContent).toContain('Конфликт версий');
    expect(container.textContent).toContain('Сессия перезагружена, актуальная версия 2.');
  });
});
