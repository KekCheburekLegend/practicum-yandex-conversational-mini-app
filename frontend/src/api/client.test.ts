import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_BASE_URL,
  ApiError,
  confirmDataExplorer,
  confirmProjectPlanner,
  confirmResearchBoard,
  createDataExplorerSessionFromFile,
  createDataExplorerSessionFromFixture,
  createProjectPlannerSession,
  createResearchBoardSession,
  getConversationHistory,
  getDataExplorerAudit,
  getDataExplorerSession,
  getInspect,
  getProjectPlannerAudit,
  getResearchBoardAudit,
  guestLogin,
  handoffDataExplorer,
  handoffProjectPlanner,
  handoffResearchBoard,
  listApps,
  listConversations,
  me,
  projectPlannerAction,
  requestDataExplorerAction,
  researchBoardAction,
  routeMessage,
  runtimeHandoff,
  saveDataExplorerConfig,
  sendAssistant,
} from './client';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function lastCall() {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  const [input, init] = call;
  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
  return { url, init: init ?? {} };
}

function headersOf(init: RequestInit): Headers {
  return new Headers(init.headers);
}

const user = {
  id: 'user-1',
  username: 'guest_abcd',
  display_name: 'Гость #ABCD',
  role: 'student',
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('auth and chat', () => {
  it('logs in a guest with cookies and unwraps the AuthResponse', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'authenticated', user }, 201));

    await expect(guestLogin()).resolves.toEqual(user);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/v1/auth/guest`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
    expect(headersOf(init).has('content-type')).toBe(false);
  });

  it('loads the current user from /auth/me', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(user));

    await expect(me()).resolves.toEqual(user);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/v1/auth/me`);
    expect(init.credentials).toBe('include');
  });

  it('posts routeMessage as JSON and parses the route response', async () => {
    const response = {
      conversation_id: 'conv-1',
      message_id: 7,
      route_trace_id: 11,
      status: 'matched',
      app_id: 'data-explorer',
      candidates: ['data-explorer'],
      launch_endpoint: '/api/data-explorer/sessions',
      inspect: { model: 'e5', confidence: 0.91 },
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const input = {
      query: 'Построй график продаж',
      conversation_id: 'conv-1',
      dataset_id: 'ds-1',
    };
    await expect(routeMessage(input)).resolves.toEqual(response);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/v1/chat/route`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(headersOf(init).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it('posts sendAssistant as JSON and parses the unified response', async () => {
    const response = {
      conversation_id: 'conv-1',
      message_id: 7,
      route_trace_id: 11,
      status: 'matched',
      app_id: 'project-planner',
      candidates: ['project-planner'],
      launch_endpoint: '/api/project-planner/sessions',
      session_id: 'session-1',
      state_version: 12,
      kind: 'action',
      reply_text: 'Добавил задачу.',
      agent: {
        status: 'completed',
        agent_id: 'studio',
        reply_text: 'Добавил задачу.',
        state_version: 12,
        applied_operations: [],
        pending_confirmations: [],
        rejected_operations: [],
        proposed_operations: [],
        warnings: [],
        handoff_to_app: null,
      },
      inspect: { model: 'e5', confidence: 0.99 },
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const input = {
      mode: 'act' as const,
      query: 'добавь задачу на 5 дней',
      conversation_id: 'conv-1',
    };
    await expect(sendAssistant(input)).resolves.toEqual(response);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/v1/assistant`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it('requests an inspect trace by numeric id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 42 }));

    await expect(getInspect(42)).resolves.toEqual({ id: 42 });

    expect(lastCall().url).toBe(`${API_BASE_URL}/api/v1/inspect/42`);
  });

  it('lists conversations and surfaces a 404 for callers to handle', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'Not Found' }, 404));

    await expect(listConversations()).rejects.toMatchObject({ status: 404, detail: 'Not Found' });
    expect(lastCall().url).toBe(`${API_BASE_URL}/api/v1/conversations`);

    const summaries = [{ id: 'conv-1', title: 'План', active_session_id: 'sess-1' }];
    fetchMock.mockResolvedValueOnce(jsonResponse({ conversations: summaries }));
    await expect(listConversations()).resolves.toEqual(summaries);
  });

  it('normalizes the runtime conversation history envelope', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      conversation: { id: 'conv-1', title: 'План' },
      messages: [{
        message_id: 7,
        role: 'user',
        content: 'Построй план',
        inspect: {
          route_trace_id: 11,
          status: 'matched',
          selected_app: 'project-planner',
          confidence: 0.91,
          latency_ms: 12,
        },
      }],
      sessions: [{
        session_id: 'sess-1',
        app_id: 'project-planner',
        current_version: 2,
        status: 'active',
      }],
    }));

    const history = await getConversationHistory('conv-1');

    expect(lastCall().url).toBe(`${API_BASE_URL}/api/v1/conversations/conv-1/history`);
    expect(history).toMatchObject({
      id: 'conv-1',
      title: 'План',
      active_session_id: 'sess-1',
      sessions: [{ session_id: 'sess-1', app_id: 'project-planner' }],
      messages: [{
        id: 7,
        message_id: 7,
        conversation_id: 'conv-1',
        role: 'user',
        content: 'Построй план',
        inspect: { selected_app: 'project-planner' },
      }],
    });
  });

  it('posts runtime handoff with app, session and optional version', async () => {
    const response = {
      app_id: 'project-planner',
      session_id: 'sess-1',
      conversation_id: 'conv-1',
      state_version: 3,
      message_id: 42,
      result: { plan: 'ok' },
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const payload = {
      app_id: 'project-planner',
      session_id: 'sess-1',
      version: 3,
    };
    await expect(runtimeHandoff(payload)).resolves.toEqual(response);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/v1/runtime/handoff`);
    expect(init.method).toBe('POST');
    expect(headersOf(init).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual(payload);
  });
});

describe('data explorer', () => {
  it('uploads a file as multipart FormData without a JSON content type', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const file = new File(['region,sales\nEU,10'], 'sales.csv', { type: 'text/csv' });

    await createDataExplorerSessionFromFile(file, 'conv-1');

    const { url, init } = lastCall();
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toBe('/api/data-explorer/sessions');
    expect(parsed.searchParams.get('conversation_id')).toBe('conv-1');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);

    const form = init.body as FormData;
    const uploaded = form.get('file');
    expect(uploaded).toBeInstanceOf(File);
    expect((uploaded as File).name).toBe('sales.csv');
    expect(headersOf(init).has('content-type')).toBe(false);
  });

  it('creates a fixture session with fixture and conversation query params', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await createDataExplorerSessionFromFixture('sales.json', 'conv-2');

    const { url, init } = lastCall();
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toBe('/api/data-explorer/sessions');
    expect(parsed.searchParams.get('fixture')).toBe('sales.json');
    expect(parsed.searchParams.get('conversation_id')).toBe('conv-2');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });

  it('gets a historical session version', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await getDataExplorerSession('sess 1', 3);

    const { url } = lastCall();
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toBe('/api/data-explorer/sessions/sess%201');
    expect(parsed.searchParams.get('version')).toBe('3');
  });

  it('saves configuration with expected_version as JSON', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const configuration = {
      filters: [{ column: 'region', operator: 'eq' as const, value: 'EU' }],
      group_by: 'region',
    };

    await saveDataExplorerConfig('sess-1', 2, configuration);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/data-explorer/sessions/sess-1`);
    expect(init.method).toBe('PUT');
    expect(headersOf(init).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({
      expected_version: 2,
      configuration,
    });
  });

  it('posts a data-explorer confirmation with decision and expected_version', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await confirmDataExplorer('sess 1', 'conf/1', 'approve', 4);

    const { url, init } = lastCall();
    expect(url).toBe(
      `${API_BASE_URL}/api/data-explorer/sessions/sess%201/confirmations/conf%2F1`,
    );
    expect(init.method).toBe('POST');
    expect(headersOf(init).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({
      decision: 'approve',
      expected_version: 4,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await confirmDataExplorer('sess-1', '42', 'reject', 7);
    expect(JSON.parse(String(lastCall().init.body))).toEqual({
      decision: 'reject',
      expected_version: 7,
    });
  });

  it('requests handoff for a specific version', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await handoffDataExplorer('sess-1', 4);

    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/data-explorer/sessions/sess-1/handoff?version=4`,
    );
  });

  it('requests a critical action and reads the audit trail', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ confirmation: { id: '1' } }, 202));

    await requestDataExplorerAction('sess 1', 3, 'reset_configuration');

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/data-explorer/sessions/sess%201/actions`);
    expect(init.method).toBe('POST');
    expect(headersOf(init).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({
      expected_version: 3,
      action: 'reset_configuration',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ events: [] }));
    await getDataExplorerAudit('sess 1');
    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/data-explorer/sessions/sess%201/audit`,
    );
  });
});

describe('project planner', () => {
  const fixtures = [
    'web-release',
    'sprint-clean',
    'deadline-conflict',
    'cycle-conflict',
    'overlap-conflict',
  ] as const;

  it.each(fixtures)('creates the %s fixture session with the backend Launch shape', async (fixture) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const launch = {
      conversation_id: 'conv-1',
      input: { kind: 'fixture' as const, fixture },
    };

    await createProjectPlannerSession(launch);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/project-planner/sessions`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(launch);
  });

  it('posts actions to the session action URL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const operation = { action: 'set_deadline' as const, target_deadline_day: 20 };

    await projectPlannerAction('plan-1', 3, operation);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/project-planner/sessions/plan-1/actions`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      expected_version: 3,
      operation,
    });
  });

  it('confirms an action and sends expected_version only when provided', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await confirmProjectPlanner('plan-1', 'conf 1', 'approve', 4);

    const first = lastCall();
    expect(first.url).toBe(
      `${API_BASE_URL}/api/project-planner/sessions/plan-1/confirmations/conf%201`,
    );
    expect(first.init.method).toBe('POST');
    expect(JSON.parse(String(first.init.body))).toEqual({
      decision: 'approve',
      expected_version: 4,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await confirmProjectPlanner('plan-1', 'conf-2', 'reject');

    expect(JSON.parse(String(lastCall().init.body))).toEqual({ decision: 'reject' });
  });

  it('requests planner handoff and audit URLs', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await handoffProjectPlanner('plan-1', 2);
    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/project-planner/sessions/plan-1/handoff?version=2`,
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ events: [] }));
    await expect(getProjectPlannerAudit('plan-1')).resolves.toEqual({ events: [] });
    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/project-planner/sessions/plan-1/audit`,
    );
  });
});

describe('research board', () => {
  it('creates a fixture session against the research-board branch endpoints', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const launch = {
      conversation_id: 'conv-1',
      input: { kind: 'fixture' as const, fixture: 'urban-trees' as const },
    };

    await createResearchBoardSession(launch);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/api/research-board/sessions`);
    expect(JSON.parse(String(init.body))).toEqual(launch);
  });

  it('posts actions and a versioned research-board confirmation', async () => {
    const operation = { action: 'remove_link' as const, link_id: 'link-1' };
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await researchBoardAction('board-1', 2, operation);

    const actionCall = lastCall();
    expect(actionCall.url).toBe(
      `${API_BASE_URL}/api/research-board/sessions/board-1/actions`,
    );
    expect(JSON.parse(String(actionCall.init.body))).toEqual({
      expected_version: 2,
      operation,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await confirmResearchBoard('board-1', 'conf-1', 'approve', 2);

    const confirmCall = lastCall();
    expect(confirmCall.url).toBe(
      `${API_BASE_URL}/api/research-board/sessions/board-1/confirmations/conf-1`,
    );
    expect(JSON.parse(String(confirmCall.init.body))).toEqual({
      decision: 'approve',
      expected_version: 2,
    });
  });

  it('requests research-board handoff and audit URLs', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await handoffResearchBoard('board-1', 5);
    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/research-board/sessions/board-1/handoff?version=5`,
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ events: [] }));
    await expect(getResearchBoardAudit('board-1')).resolves.toEqual({ events: [] });
    expect(lastCall().url).toBe(
      `${API_BASE_URL}/api/research-board/sessions/board-1/audit`,
    );
  });
});

describe('errors and registry', () => {
  it('maps a 409 response to ApiError(status, detail, body)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Конфликт версий' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const request = saveDataExplorerConfig('sess-1', 1, {});
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 409,
      detail: 'Конфликт версий',
      body: { detail: 'Конфликт версий' },
    });
  });

  it('uses a non-JSON error body as the detail', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Server exploded', { status: 500, headers: { 'Content-Type': 'text/plain' } }),
    );

    await expect(getInspect(1)).rejects.toMatchObject({
      status: 500,
      detail: 'Server exploded',
    });
  });

  it('throws a 404 from the not-yet-implemented registry', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'Not Found' }, 404));

    await expect(listApps()).rejects.toMatchObject({ status: 404, detail: 'Not Found' });
    expect(lastCall().url).toBe(`${API_BASE_URL}/api/v1/apps`);
  });

  it('accepts both raw and enveloped registry responses', async () => {
    const apps = [{ app_id: 'data-explorer', name: 'Data Explorer' }];
    fetchMock.mockResolvedValueOnce(jsonResponse(apps));

    await expect(listApps()).resolves.toEqual(apps);

    fetchMock.mockResolvedValueOnce(jsonResponse({ apps }));
    await expect(listApps()).resolves.toEqual(apps);
  });
});
