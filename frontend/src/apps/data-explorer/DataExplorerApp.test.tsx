// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataExplorerData, DataExplorerSession } from '../../api/types';
import type { MiniAppSession } from '../types';
import { DataExplorerApp } from './DataExplorerApp';

vi.mock('../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api')>();
  return {
    ...actual,
    confirmDataExplorer: vi.fn(),
    createDataExplorerSessionFromFile: vi.fn(),
    createDataExplorerSessionFromFixture: vi.fn(),
    getDataExplorerAudit: vi.fn(),
    getDataExplorerSession: vi.fn(),
    requestDataExplorerAction: vi.fn(),
    runtimeHandoff: vi.fn(),
    saveDataExplorerConfig: vi.fn(),
  };
});

import {
  ApiError,
  confirmDataExplorer,
  createDataExplorerSessionFromFixture,
  getDataExplorerAudit,
  requestDataExplorerAction,
  runtimeHandoff,
  saveDataExplorerConfig,
} from '../../api';

const session: MiniAppSession = {
  session_id: 'session-1',
  app_id: 'data-explorer',
  conversation_id: 'conversation-1',
  app_version: '1.0.0',
  state_schema_version: '1.0',
  state_version: 1,
  updated_at: '2026-01-01T00:00:00Z',
  payload: {
    dataset: {
      dataset_id: 'dataset-1',
      filename: 'sales.csv',
      sha256: 'hash',
      s3_key: 'datasets/sales.csv',
    },
  },
  ui_schema: { schema_version: '1.0', app_id: 'data-explorer', nodes: [] },
  data: {
    columns: ['category', 'amount', 'quantity', 'active', 'comment'],
    rows: [
      ['книги', 100, 2, true, 'Новинка'],
      ['курсы', 200, 3, false, null],
      ['книги', 300, 4, true, 'Подарок'],
      [null, 50, 5, null, null],
    ],
  },
};

const savedView: DataExplorerSession = {
  state: {
    ...session,
    state_version: 2,
    payload: {
      dataset: {
        dataset_id: 'dataset-1',
        filename: 'sales.csv',
        sha256: 'hash',
        s3_key: 'datasets/sales.csv',
      },
      configuration: {
        filters: [{ column: 'category', operator: 'eq', value: 'книги' }],
        group_by: null,
        what_if: null,
      },
    },
  },
  data: session.data as DataExplorerData,
  ui_schema: session.ui_schema,
};

describe('DataExplorerApp', () => {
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

  function render() {
    act(() => root.render(
      <DataExplorerApp
        appId="data-explorer"
        conversationId="conversation-1"
        session={session}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />,
    ));
  }

  /** Opens the category picker from the tools row above the table. */
  function openFilters() {
    const toggle = [...container.querySelectorAll('button')]
      .find((candidate) => candidate.getAttribute('aria-expanded') !== null
        && /Категория|книги|игрушки/.test(candidate.textContent ?? ''))
      ?? container.querySelector('button[aria-expanded]:not([aria-expanded="false"])');
    if (!toggle) throw new Error('Кнопка фильтра не найдена');
    act(() => (toggle as HTMLButtonElement).click());
  }

  it('renders the source indicator, header and local table', () => {
    render();
    expect(container.textContent).toContain('исходные данные не изменяются');
    expect(container.textContent).toContain('sales.csv');
    expect(container.textContent).toContain('Rows4');
    expect(container.querySelector('table')?.textContent).toContain('книги');
    expect(container.textContent).toContain('Группировка:');
    expect(container.textContent).not.toContain('+ Вычисляемая');
  });

  it('keeps forms closed until a tool button is pressed', () => {
    render();
    // Every form, filters included, waits for its own button on the tools row.
    expect(container.querySelectorAll('select')).toHaveLength(0);

    openFilters();
    const selects = container.querySelectorAll('select');
    expect(selects.length).toBeGreaterThanOrEqual(1);

    act(() => {
      const category = selects[0] as HTMLSelectElement;
      category.value = 'книги';
      category.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(container.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(2);
    expect(saveDataExplorerConfig).not.toHaveBeenCalled();
  });

  it('saves the configuration and hands off the saved version', async () => {
    vi.mocked(saveDataExplorerConfig).mockResolvedValue(savedView);
    vi.mocked(runtimeHandoff).mockResolvedValue({
      app_id: 'data-explorer',
      session_id: 'session-1',
      state_version: 2,
      result: { count: 2, sums: { amount: 400 } },
    });
    render();
    openFilters();

    act(() => {
      const category = container.querySelectorAll('select')[0] as HTMLSelectElement;
      category.value = 'книги';
      category.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await act(async () => {
      const save = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Сохранить конфигурацию');
      save?.click();
    });

    expect(saveDataExplorerConfig).toHaveBeenCalledWith(
      'session-1',
      1,
      {
        filters: [{ column: 'category', operator: 'eq', value: 'книги' }],
        group_by: null,
        what_if: null,
      },
    );
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'session-1', state_version: 2 }),
    );
    expect(container.textContent).toContain('Конфигурация сохранена: версия 2.');

    await act(async () => {
      const handoff = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Вернуть итог в чат');
      handoff?.click();
    });

    expect(runtimeHandoff).toHaveBeenCalledWith({
      app_id: 'data-explorer',
      session_id: 'session-1',
      version: 2,
    });
    expect(onHandoff).toHaveBeenCalledWith(expect.objectContaining({ state_version: 2 }));
  });

  it('shows a reload prompt on a save version conflict', async () => {
    vi.mocked(saveDataExplorerConfig).mockRejectedValue(
      new ApiError(409, 'Конфликт версий'),
    );
    render();
    openFilters();

    act(() => {
      const category = container.querySelectorAll('select')[0] as HTMLSelectElement;
      category.value = 'книги';
      category.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await act(async () => {
      const save = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Сохранить конфигурацию');
      save?.click();
    });

    expect(container.textContent).toContain('Конфликт версий');
    expect(
      [...container.querySelectorAll('button')]
        .some(candidate => candidate.textContent === 'Загрузить актуальную версию'),
    ).toBe(true);
  });

  it('launches a fixture through the API and forwards the normalized session', async () => {
    vi.mocked(createDataExplorerSessionFromFixture).mockResolvedValue(savedView);
    act(() => root.render(
      <DataExplorerApp
        appId="data-explorer"
        conversationId="conversation-1"
        session={null}
        onSessionChange={onSessionChange}
        onHandoff={onHandoff}
        onInspect={onInspect}
      />,
    ));

    await act(async () => {
      const fixture = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Фикстура sales.csv');
      fixture?.click();
    });

    expect(createDataExplorerSessionFromFixture).toHaveBeenCalledWith(
      'sales.csv',
      'conversation-1',
    );
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({
        app_id: 'data-explorer',
        session_id: 'session-1',
        data: session.data,
      }),
    );
  });

  it('requests reset through the server gate and applies it only after approval', async () => {
    const pendingView: DataExplorerSession = {
      ...savedView,
      state: { ...savedView.state, state_version: 1 },
      confirmation: {
        id: 'conf-1',
        status: 'pending',
        expected_version: 1,
        operation: { action: 'reset_configuration' },
      },
    };
    const resetView: DataExplorerSession = {
      ...savedView,
      state: {
        ...savedView.state,
        state_version: 2,
        payload: {
          ...savedView.state.payload,
          configuration: {},
        },
      },
      confirmation: {
        id: 'conf-1',
        status: 'executed',
        reset: true,
        operation: { action: 'reset_configuration' },
      },
    };
    vi.mocked(requestDataExplorerAction).mockResolvedValue(pendingView);
    vi.mocked(confirmDataExplorer).mockResolvedValue(resetView);
    vi.mocked(getDataExplorerAudit).mockResolvedValue({ events: [] });
    render();

    await act(async () => {
      const reset = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Сбросить настройки');
      reset?.click();
    });

    expect(requestDataExplorerAction).toHaveBeenCalledWith(
      'session-1',
      1,
      'reset_configuration',
    );
    // Nothing is applied before the user confirms.
    expect(onSessionChange).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Сбросить настройки?');
    expect(confirmDataExplorer).not.toHaveBeenCalled();

    await act(async () => {
      const approve = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Сбросить');
      approve?.click();
    });

    expect(confirmDataExplorer).toHaveBeenCalledWith(
      'session-1',
      'conf-1',
      'approve',
      1,
    );
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'session-1', state_version: 2 }),
    );
    expect(container.textContent).toContain('Настройки сброшены: версия 2.');
  });

  it('rejects a pending critical action without changing state', async () => {
    const pendingView: DataExplorerSession = {
      ...savedView,
      state: { ...savedView.state, state_version: 1 },
      confirmation: {
        id: 'conf-2',
        status: 'pending',
        expected_version: 1,
        operation: { action: 'export' },
      },
    };
    const rejectedView: DataExplorerSession = {
      ...pendingView,
      confirmation: { id: 'conf-2', status: 'rejected', operation: { action: 'export' } },
    };
    vi.mocked(requestDataExplorerAction).mockResolvedValue(pendingView);
    vi.mocked(confirmDataExplorer).mockResolvedValue(rejectedView);
    vi.mocked(getDataExplorerAudit).mockResolvedValue({ events: [] });
    render();

    await act(async () => {
      const exportButton = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Экспорт снимка');
      exportButton?.click();
    });

    expect(requestDataExplorerAction).toHaveBeenCalledWith('session-1', 1, 'export');

    await act(async () => {
      const reject = [...container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === 'Отклонить');
      reject?.click();
    });

    expect(confirmDataExplorer).toHaveBeenCalledWith('session-1', 'conf-2', 'reject', 1);
    expect(container.textContent).toContain('Действие отклонено.');
    expect(onSessionChange).toHaveBeenCalledWith(
      expect.objectContaining({ state_version: 1 }),
    );
  });
});
