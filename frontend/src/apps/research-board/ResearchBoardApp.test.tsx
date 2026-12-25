// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  confirmResearchBoard,
  createResearchBoardSession,
  researchBoardAction,
  runtimeHandoff,
} from '../../api';
import type { ResearchBoardSession } from '../../api/types';
import type { Board } from '../../engines/researchBoard';
import { toMiniAppSession } from '../types';
import { ResearchBoardApp } from './ResearchBoardApp';

vi.mock('../../api', () => {
  class ApiError extends Error {
    readonly status: number;
    readonly detail: string;
    readonly body?: unknown;

    constructor(status: number, detail: string, body?: unknown) {
      super(detail);
      this.name = 'ApiError';
      this.status = status;
      this.detail = detail;
      this.body = body;
    }
  }

  return {
    ApiError,
    createResearchBoardSession: vi.fn(),
    getResearchBoardSession: vi.fn(),
    researchBoardAction: vi.fn(),
    confirmResearchBoard: vi.fn(),
    runtimeHandoff: vi.fn(),
  };
});

const board: Board = {
  title: 'Деревья и температура в городе',
  claims: [
    { id: 'summer-heat', text: 'Деревья снижают дневную температуру.' },
    { id: 'maintenance', text: 'Содержание деревьев снизит расходы.' },
  ],
  sources: [
    { id: 'study', title: 'Учебный отчёт', url: 'https://example.org/study' },
  ],
  evidence: [
    { id: 'day-results', source_id: 'study', excerpt: 'Днём было прохладнее.', locator: 'Раздел 2' },
  ],
  links: [
    {
      id: 'day-support',
      from_type: 'evidence',
      from_id: 'day-results',
      to_claim_id: 'summer-heat',
      relation: 'supports',
    },
  ],
  resolutions: [],
};

const view: ResearchBoardSession = {
  state: {
    session_id: 'session-1',
    app_id: 'research-board',
    app_version: '1.0.0',
    state_schema_version: '1.0',
    state_version: 3,
    updated_at: '2026-01-01T00:00:00Z',
    payload: board,
  },
  ui_schema: { schema_version: '1.0', app_id: 'research-board', nodes: [] },
};

describe('ResearchBoardApp', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSessionChange = vi.fn();
  const onHandoff = vi.fn();
  const onInspect = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    onSessionChange.mockClear();
    onHandoff.mockClear();
    onInspect.mockClear();
    vi.mocked(researchBoardAction).mockReset();
    vi.mocked(confirmResearchBoard).mockReset();
    vi.mocked(runtimeHandoff).mockReset();
    vi.mocked(createResearchBoardSession).mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderSession() {
    act(() => {
      root.render(
        <ResearchBoardApp
          appId="research-board"
          conversationId="conversation-1"
          session={toMiniAppSession('research-board', view, 'conversation-1')}
          onSessionChange={onSessionChange}
          onHandoff={onHandoff}
          onInspect={onInspect}
        />,
      );
    });
  }

  function button(label: string): HTMLButtonElement {
    const match = Array.from(container.querySelectorAll('button')).find((item) =>
      item.textContent?.includes(label),
    );
    if (!match) throw new Error(`Button ${label} not found`);
    return match;
  }

  /** Chips live in the canvas header; the same states are also in the forms. */
  function chip(label: string): HTMLButtonElement {
    const match = Array.from(
      container.querySelectorAll('[aria-label="Фильтр утверждений"] button'),
    ).find((item) => item.textContent === label);
    if (!match) throw new Error(`Chip ${label} not found`);
    return match as HTMLButtonElement;
  }

  /** Export and handoff are buttons in the tools row; each opens its form. */
  function openReport() {
    const toggle = container.querySelector('button[aria-controls="board-report"]');
    if (!toggle) throw new Error('Сводка доски не найдена');
    act(() => (toggle as HTMLButtonElement).click());
  }

  it('opens a form from the tools row and edits a claim text in place', () => {
    renderSession();

    act(() => button('+ Утверждение').click());
    expect(container.querySelector('[data-panel="claim"]')?.textContent)
      .toContain('Добавить утверждение');
    act(() => button('Закрыть').click());

    const text = container.querySelector('[data-status="supported"] button[title="Клик — редактировать текст"]');
    if (!text) throw new Error('Текст утверждения не найден');
    act(() => (text as HTMLElement).click());
    const editor = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!editor) throw new Error('Редактор не открылся');
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    act(() => {
      setValue?.call(editor, 'Деревья снижают температуру на 3 градуса.');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Сохранить').disabled).toBe(false);

    openReport();
    expect(container.textContent).toContain('state_version: 3');
  });

  it('renders the board, toggles contradictions and filters claims', () => {
    renderSession();

    expect(container.textContent).toContain('Деревья и температура в городе');
    expect(container.textContent).toContain('Нет источника');
    expect(chip('Все').getAttribute('aria-pressed')).toBe('true');
    act(() => button('Отчёт').click());
    expect(container.textContent).toContain('Нет открытых противоречий');

    act(() => button('Отчёт').click());
    expect(container.textContent).not.toContain('Нет открытых противоречий');

    act(() => chip('Без источников').click());
    expect(chip('Без источников').getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Содержание деревьев снизит расходы.');
    expect(container.querySelector('[data-status="supported"]')).toBeNull();
  });

  it('shows the unsourced warning before calling runtime handoff', () => {
    renderSession();

    const handoff = button('Итог в чат');
    expect(handoff.closest('details')).toBeNull();
    act(() => handoff.click());
    act(() => button('Вернуть итог в чат').click());

    expect(container.textContent).toContain('Вернуть итог с предупреждением');
    expect(container.textContent).toContain('Содержание деревьев снизит расходы.');
    expect(container.textContent).toContain('Всё равно вернуть');
    expect(onHandoff).not.toHaveBeenCalled();

    act(() => button('Отмена').click());
    expect(container.textContent).not.toContain('Вернуть итог с предупреждением');
  });

  it('confirms a critical export through the dialog and shows the snapshot', async () => {
    vi.mocked(researchBoardAction).mockResolvedValue({
      state: { ...view.state },
      ui_schema: view.ui_schema,
      confirmation: {
        id: '42',
        status: 'pending',
        expected_version: 3,
        operation: { action: 'export' },
      },
    });
    vi.mocked(confirmResearchBoard).mockResolvedValue({
      state: { ...view.state, state_version: 3 },
      ui_schema: view.ui_schema,
      confirmation: {
        id: '42',
        status: 'executed',
        export: {
          state: { ...view.state },
          ui_schema: view.ui_schema,
        },
      },
    });

    renderSession();

    act(() => button('Экспорт').click());

    await act(async () => {
      button('Экспортировать доску').click();
    });

    expect(container.textContent).toContain('Экспортировать доску?');
    expect(container.textContent).toContain('"action": "export"');
    expect(confirmResearchBoard).not.toHaveBeenCalled();

    await act(async () => {
      button('Подтвердить').click();
    });

    expect(confirmResearchBoard).toHaveBeenCalledWith('session-1', '42', 'approve', 3);
    expect(onSessionChange).toHaveBeenCalled();
    expect(container.textContent).toContain('Снимок экспорта');
    expect(container.querySelector('pre[aria-label="Снимок экспорта"]')?.textContent).toContain(
      '"session_id": "session-1"',
    );
  });

  it('proceeds with runtime handoff after the warning', async () => {
    vi.mocked(runtimeHandoff).mockResolvedValue({ app_id: 'research-board', result: 'ok' });
    renderSession();

    act(() => button('Итог в чат').click());
    act(() => button('Вернуть итог в чат').click());
    await act(async () => {
      button('Всё равно вернуть').click();
    });

    expect(runtimeHandoff).toHaveBeenCalledWith({
      app_id: 'research-board',
      session_id: 'session-1',
      version: 3,
    });
    expect(onHandoff).toHaveBeenCalledWith({ app_id: 'research-board', result: 'ok' });
    expect(container.textContent).not.toContain('Вернуть итог с предупреждением');
  });

  it('launches the empty board template instead of the demo fixture', async () => {
    vi.mocked(createResearchBoardSession).mockResolvedValue({
      state: {
        ...view.state,
        payload: {
          title: 'Новая доска',
          claims: [],
          sources: [],
          evidence: [],
          links: [],
          resolutions: [],
        },
      },
      ui_schema: view.ui_schema,
    });
    act(() => root.render(
      <ResearchBoardApp
        appId="research-board"
        conversationId="conversation-1"
        session={null}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />,
    ));

    await act(async () => {
      button('+ Пустая доска').click();
    });

    expect(createResearchBoardSession).toHaveBeenCalledWith({
      conversation_id: 'conversation-1',
      input: {
        kind: 'structured',
        board: expect.objectContaining({
          title: 'Новая доска',
          claims: [],
          sources: [],
        }),
      },
    });
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ app_id: 'research-board', session_id: 'session-1' }),
    );
  });
});
