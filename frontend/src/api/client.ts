import { miniAppsById } from '../apps/catalog';
import type {
  AppId,
  AppInfo,
  AppListResponse,
  AssistantInput,
  AssistantResponse,
  AuditResponse,
  AuthResponse,
  ChatMessage,
  CollaborateRequest,
  CollaborateResponse,
  ConfirmationDecision,
  ConversationHistory,
  ConversationListResponse,
  ConversationSessionSummary,
  ConversationSummary,
  DataExplorerConfiguration,
  DataExplorerCriticalAction,
  DataExplorerFixture,
  DataExplorerPayload,
  DataExplorerSession,
  LlmConnection,
  LlmConnectionInput,
  LlmConnectionTestInput,
  LlmConnectionTestResult,
  LlmConnectionsResponse,
  PlannerOperation,
  ProjectPlannerHandoff,
  ProjectPlannerLaunchInput,
  ProjectPlannerSession,
  ResearchBoardFilter,
  ResearchBoardHandoff,
  ResearchBoardLaunchInput,
  ResearchBoardOperation,
  ResearchBoardSession,
  RouteMessageInput,
  RouteResponse,
  RuntimeHandoffInput,
  RuntimeHandoffResponse,
  StateEnvelope,
  User,
} from './types';

const DEFAULT_API_BASE_URL = '';

/** Configure with VITE_API_BASE_URL at build/dev-server start. */
export const API_BASE_URL = (
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? DEFAULT_API_BASE_URL
).replace(/\/+$/, '');

export class ApiError extends Error {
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

/** `RequestInit` with a body that may still be an unserialized JSON value. */
export interface ApiRequestInit extends Omit<RequestInit, 'body'> {
  body?: unknown;
}

type QueryValue = string | number | boolean | null | undefined;

export function queryString(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

function urlFor(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${suffix}`;
}

function isPlainJsonBody(value: unknown): boolean {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function detailFrom(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === 'string') return detail;
    if (detail !== undefined) {
      try {
        return JSON.stringify(detail);
      } catch {
        return String(detail);
      }
    }
  }
  if (typeof body === 'string' && body.trim()) return body;
  return fallback || 'Request failed';
}

/**
 * Low-level fetch wrapper. JSON objects are serialized automatically and
 * FormData uploads keep the browser-provided multipart boundary.
 */
export async function request<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body;

  if (isPlainJsonBody(body)) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    body = JSON.stringify(body);
  }

  const response = await fetch(urlFor(path), {
    ...init,
    body: body as BodyInit | null | undefined,
    credentials: 'include',
    headers,
  });
  const parsed = await parseBody(response);

  if (!response.ok) {
    throw new ApiError(response.status, detailFrom(parsed, response.statusText), parsed);
  }

  return parsed as T;
}

/* -------------------------------------------------------------------------- */
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Creates/authenticates a guest and returns its user record. The backend wraps
 * the user in `{ status, user }`; both the wrapped and bare shapes are accepted.
 */
export async function guestLogin(): Promise<User> {
  const response = await request<AuthResponse | User>('/api/v1/auth/guest', {
    method: 'POST',
  });
  if (response && typeof response === 'object' && 'user' in response) {
    return (response as AuthResponse).user;
  }
  return response as User;
}

export function me(): Promise<User> {
  return request<User>('/api/v1/auth/me');
}

export async function login(username: string, password: string): Promise<User> {
  return (await request<AuthResponse>('/api/v1/auth/login', { method: 'POST', body: { username, password } })).user;
}

/** Clears the auth cookie; the caller drops its local session afterwards. */
export async function logout(): Promise<void> {
  await request<unknown>('/api/v1/auth/logout', { method: 'POST' });
}

export async function register(username: string, display_name: string, password: string): Promise<User> {
  return (await request<AuthResponse>('/api/v1/auth/register', { method: 'POST', body: { username, display_name, password } })).user;
}

/* -------------------------------------------------------------------------- */
/* Chat                                                                      */
/* -------------------------------------------------------------------------- */

export function routeMessage(input: RouteMessageInput): Promise<RouteResponse> {
  return request<RouteResponse>('/api/v1/chat/route', {
    method: 'POST',
    body: { ...input },
  });
}

/**
 * One assistant turn: the backend routes first, then answers or hands the turn
 * to the agent of the routed app/session. The shell never picks the app itself.
 */
export function sendAssistant(input: AssistantInput): Promise<AssistantResponse> {
  return request<AssistantResponse>('/api/v1/assistant', {
    method: 'POST',
    body: { ...input },
  });
}

export function getInspect(traceId: string | number): Promise<unknown> {
  return request<unknown>(`/api/v1/inspect/${encodeURIComponent(String(traceId))}`);
}

/**
 * Lists conversations owned by the current user. The runtime wraps the list in
 * `{ conversations }`; a bare array is accepted for older/alternate builds.
 */
export async function listConversations(): Promise<ConversationSummary[]> {
  const response = await request<ConversationSummary[] | ConversationListResponse>(
    '/api/v1/conversations',
  );
  if (Array.isArray(response)) return response;
  if (response && Array.isArray(response.conversations)) return response.conversations;
  throw new Error('Unexpected conversations response: expected ConversationSummary[]');
}

interface RawHistoryMessage {
  id?: string | number;
  message_id?: string | number;
  conversation_id?: string;
  role: ChatMessage['role'];
  content: string;
  dataset_id?: string | null;
  app_session_id?: string | null;
  state_version?: number | null;
  handoff_payload?: unknown;
  inspect?: ChatMessage['inspect'];
  created_at?: string;
  [key: string]: unknown;
}

interface ConversationHistoryEnvelope {
  conversation: { id: string; title: string };
  messages: RawHistoryMessage[];
  sessions?: ConversationSessionSummary[];
}

/**
 * Loads one conversation with its messages and app sessions. The runtime
 * returns `{ conversation, messages, sessions }`; the normalized result keeps
 * the `ConversationHistory` shape used by the UI. A bare conversation payload
 * is still accepted.
 */
export async function getConversationHistory(id: string): Promise<ConversationHistory> {
  const response = await request<ConversationHistory | ConversationHistoryEnvelope>(
    `/api/v1/conversations/${encodeURIComponent(id)}/history`,
  );

  if ('conversation' in response && response.conversation) {
    const envelope = response as ConversationHistoryEnvelope;
    const conversation = envelope.conversation;
    const sessions = envelope.sessions ?? [];
    return {
      id: conversation.id,
      title: conversation.title,
      messages: envelope.messages.map((message, index) => ({
        ...message,
        id: message.id ?? message.message_id ?? index,
        conversation_id: message.conversation_id ?? conversation.id,
      })),
      sessions,
      active_session_id: sessions.at(-1)?.session_id ?? null,
    };
  }

  return response as ConversationHistory;
}

/** Persists the current mini-app state as a studio message in its conversation. */
export function runtimeHandoff(input: RuntimeHandoffInput): Promise<RuntimeHandoffResponse> {
  return request<RuntimeHandoffResponse>('/api/v1/runtime/handoff', {
    method: 'POST',
    body: { ...input },
  });
}

/* -------------------------------------------------------------------------- */
/* Data Explorer                                                             */
/* -------------------------------------------------------------------------- */

const DATA_EXPLORER_PATH = '/api/data-explorer/sessions';

function versionQuery(version?: number): string {
  return version === undefined ? '' : queryString({ version });
}

export function createDataExplorerSessionFromFile(
  file: File,
  conversationId?: string,
): Promise<DataExplorerSession> {
  const form = new FormData();
  form.append('file', file, file.name);
  return request<DataExplorerSession>(
    `${DATA_EXPLORER_PATH}${queryString({ conversation_id: conversationId })}`,
    { method: 'POST', body: form },
  );
}

export function createDataExplorerSessionFromFixture(
  fixture: DataExplorerFixture,
  conversationId?: string,
): Promise<DataExplorerSession> {
  return request<DataExplorerSession>(
    `${DATA_EXPLORER_PATH}${queryString({ fixture, conversation_id: conversationId })}`,
    { method: 'POST' },
  );
}

export function getDataExplorerSession(
  id: string,
  version?: number,
): Promise<DataExplorerSession> {
  return request<DataExplorerSession>(
    `${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}${versionQuery(version)}`,
  );
}

export function saveDataExplorerConfig(
  id: string,
  expectedVersion: number,
  configuration: DataExplorerConfiguration,
): Promise<DataExplorerSession> {
  return request<DataExplorerSession>(`${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { expected_version: expectedVersion, configuration },
  });
}

/**
 * Requests a critical Data Explorer action. The backend answers `202` with the
 * unchanged view plus a pending `confirmation`; the action is applied only
 * after approval via `confirmDataExplorer`.
 */
export function requestDataExplorerAction(
  id: string,
  expectedVersion: number,
  action: DataExplorerCriticalAction,
): Promise<DataExplorerSession> {
  return request<DataExplorerSession>(
    `${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}/actions`,
    {
      method: 'POST',
      body: { expected_version: expectedVersion, action },
    },
  );
}

/**
 * Подтверждает или отклоняет критическое действие Data Explorer (сброс
 * конфигурации или экспорт). Эндпоинт требует и `decision`, и `expected_version`.
 */
export function confirmDataExplorer(
  id: string,
  confirmationId: string,
  decision: ConfirmationDecision,
  expectedVersion: number,
): Promise<DataExplorerSession> {
  return request<DataExplorerSession>(
    `${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}/confirmations/${encodeURIComponent(confirmationId)}`,
    {
      method: 'POST',
      body: { decision, expected_version: expectedVersion },
    },
  );
}

export function getDataExplorerAudit(id: string): Promise<AuditResponse> {
  return request<AuditResponse>(
    `${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}/audit`,
  );
}

export function handoffDataExplorer(
  id: string,
  version?: number,
): Promise<StateEnvelope<DataExplorerPayload>> {
  return request<StateEnvelope<DataExplorerPayload>>(
    `${DATA_EXPLORER_PATH}/${encodeURIComponent(id)}/handoff${versionQuery(version)}`,
  );
}

/* -------------------------------------------------------------------------- */
/* Project Planner                                                           */
/* -------------------------------------------------------------------------- */

const PROJECT_PLANNER_PATH = '/api/project-planner/sessions';

export function createProjectPlannerSession(
  input: ProjectPlannerLaunchInput,
): Promise<ProjectPlannerSession> {
  return request<ProjectPlannerSession>(PROJECT_PLANNER_PATH, {
    method: 'POST',
    body: input,
  });
}

export function getProjectPlannerSession(
  id: string,
  version?: number,
): Promise<ProjectPlannerSession> {
  return request<ProjectPlannerSession>(
    `${PROJECT_PLANNER_PATH}/${encodeURIComponent(id)}${versionQuery(version)}`,
  );
}

export function projectPlannerAction(
  id: string,
  expectedVersion: number,
  operation: PlannerOperation,
): Promise<ProjectPlannerSession> {
  return request<ProjectPlannerSession>(
    `${PROJECT_PLANNER_PATH}/${encodeURIComponent(id)}/actions`,
    {
      method: 'POST',
      body: { expected_version: expectedVersion, operation },
    },
  );
}

/**
 * Confirms or rejects a planner action.
 *
 * The current planner `Decision` model requires `expected_version`; the UI
 * always passes `session.state_version`. The parameter stays optional here so
 * older/alternate backend builds that accepted only `{ decision }` still work.
 */
export function confirmProjectPlanner(
  id: string,
  confirmationId: string,
  decision: ConfirmationDecision,
  expectedVersion?: number,
): Promise<ProjectPlannerSession> {
  const body: { decision: ConfirmationDecision; expected_version?: number } = { decision };
  if (expectedVersion !== undefined) body.expected_version = expectedVersion;
  return request<ProjectPlannerSession>(
    `${PROJECT_PLANNER_PATH}/${encodeURIComponent(id)}/confirmations/${encodeURIComponent(confirmationId)}`,
    { method: 'POST', body },
  );
}

export function handoffProjectPlanner(
  id: string,
  version?: number,
): Promise<ProjectPlannerHandoff> {
  return request<ProjectPlannerHandoff>(
    `${PROJECT_PLANNER_PATH}/${encodeURIComponent(id)}/handoff${versionQuery(version)}`,
  );
}

export function getProjectPlannerAudit(id: string): Promise<AuditResponse> {
  return request<AuditResponse>(
    `${PROJECT_PLANNER_PATH}/${encodeURIComponent(id)}/audit`,
  );
}

/* -------------------------------------------------------------------------- */
/* Research Board                                                            */
/* -------------------------------------------------------------------------- */

const RESEARCH_BOARD_PATH = '/api/research-board/sessions';

export function createResearchBoardSession(
  input: ResearchBoardLaunchInput,
): Promise<ResearchBoardSession> {
  return request<ResearchBoardSession>(RESEARCH_BOARD_PATH, {
    method: 'POST',
    body: input,
  });
}

export function getResearchBoardSession(
  id: string,
  version?: number,
  boardFilter?: ResearchBoardFilter,
): Promise<ResearchBoardSession> {
  return request<ResearchBoardSession>(
    `${RESEARCH_BOARD_PATH}/${encodeURIComponent(id)}${queryString({
      version,
      board_filter: boardFilter,
    })}`,
  );
}

export function researchBoardAction(
  id: string,
  expectedVersion: number,
  operation: ResearchBoardOperation,
): Promise<ResearchBoardSession> {
  return request<ResearchBoardSession>(
    `${RESEARCH_BOARD_PATH}/${encodeURIComponent(id)}/actions`,
    {
      method: 'POST',
      body: { expected_version: expectedVersion, operation },
    },
  );
}

/**
 * Research Board confirmation requires `expected_version` (unlike the current
 * planner endpoint) and is therefore a required argument here.
 */
export function confirmResearchBoard(
  id: string,
  confirmationId: string,
  decision: ConfirmationDecision,
  expectedVersion: number,
): Promise<ResearchBoardSession> {
  return request<ResearchBoardSession>(
    `${RESEARCH_BOARD_PATH}/${encodeURIComponent(id)}/confirmations/${encodeURIComponent(confirmationId)}`,
    {
      method: 'POST',
      body: { decision, expected_version: expectedVersion },
    },
  );
}

export function handoffResearchBoard(
  id: string,
  version?: number,
): Promise<ResearchBoardHandoff> {
  return request<ResearchBoardHandoff>(
    `${RESEARCH_BOARD_PATH}/${encodeURIComponent(id)}/handoff${versionQuery(version)}`,
  );
}

export function getResearchBoardAudit(id: string): Promise<AuditResponse> {
  return request<AuditResponse>(
    `${RESEARCH_BOARD_PATH}/${encodeURIComponent(id)}/audit`,
  );
}

/* -------------------------------------------------------------------------- */
/* Registry (endpoint planned, not mounted on dev)                           */
/* -------------------------------------------------------------------------- */

function normalizeAppInfo(app: AppInfo): AppInfo {
  return {
    ...app,
    name: app.name ?? app.title ?? String(app.app_id),
  };
}

/**
 * Fetches the app registry. Both `AppInfo[]` and `{ apps }` response envelopes
 * are accepted; backend summaries expose `title`, normalized here into `name`.
 */
export async function listApps(): Promise<AppInfo[]> {
  const response = await request<AppInfo[] | AppListResponse>('/api/v1/apps');
  if (Array.isArray(response)) return response.map(normalizeAppInfo);
  if (response && Array.isArray(response.apps)) return response.apps.map(normalizeAppInfo);
  throw new Error('Unexpected registry response: expected AppInfo[] or { apps: AppInfo[] }');
}

/* -------------------------------------------------------------------------- */
/* Conversation lifecycle                                                    */
/* -------------------------------------------------------------------------- */

/** Deletes a conversation and its sessions. Backend answers `204 No Content`. */
export async function deleteConversation(id: string): Promise<void> {
  await request<void>(`/api/v1/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/* -------------------------------------------------------------------------- */
/* Session history (audit + rollback)                                        */
/* -------------------------------------------------------------------------- */

const SESSION_PATHS = miniAppsById;

function sessionPath(appId: AppId, sessionId: string) {
  const config = SESSION_PATHS[appId];
  if (!config) throw new Error(`Unknown mini-app: ${appId}`);
  return `${config.launchEndpoint}/${encodeURIComponent(sessionId)}`;
}

/**
 * Fetches the audit trail for a session. All three apps share the
 * `{ events: [...] }` envelope; Data Explorer previously lacked a client
 * binding, so it is added here uniformly.
 */
export function getSessionAudit(appId: AppId, sessionId: string): Promise<AuditResponse> {
  return request<AuditResponse>(`${sessionPath(appId, sessionId)}/audit`);
}

/**
 * Rolls a session back to an earlier version. The caller passes the version it
 * currently holds so the backend can reject stale writes with `409`.
 */
export function rollbackSession(
  appId: AppId,
  sessionId: string,
  targetVersion: number,
  expectedVersion: number,
): Promise<unknown> {
  return request<unknown>(`${sessionPath(appId, sessionId)}/rollback/${targetVersion}`, {
    method: 'POST',
    body: { expected_version: expectedVersion },
  });
}

/* -------------------------------------------------------------------------- */
/* AI agents                                                                 */
/* -------------------------------------------------------------------------- */

export interface AgentsStatus {
  enabled: boolean;
  agents: Array<{ agent_id?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** Reports whether AI collaboration is enabled and which agents registered. */
export function getAgentsStatus(appId?: AppId): Promise<AgentsStatus> {
  return request<AgentsStatus>(`/api/v1/agents/status${appId ? `?app_id=${encodeURIComponent(appId)}` : ''}`);
}

/**
 * Runs one cooperation step with the configured AI agent for a live session.
 * The backend reloads the session, rejects a stale `expected_version` with 409
 * and applies only operations that the app's own action endpoint accepts.
 */
export function collaborateWithAgent(input: CollaborateRequest): Promise<CollaborateResponse> {
  return request<CollaborateResponse>('/api/v1/agents/collaborate', {
    method: 'POST',
    body: { ...input },
  });
}

/* -------------------------------------------------------------------------- */
/* User LLM connections                                                       */
/* -------------------------------------------------------------------------- */

/** Lists the user's own LLM providers, the active choice and the studio model. */
export function getLlmConnections(): Promise<LlmConnectionsResponse> {
  return request<LlmConnectionsResponse>('/api/v1/llm/connections');
}

export function createLlmConnection(input: LlmConnectionInput): Promise<LlmConnection> {
  return request<LlmConnection>('/api/v1/llm/connections', {
    method: 'POST',
    body: { ...input },
  });
}

/** Empty `api_key` keeps the stored key untouched on the backend. */
export function updateLlmConnection(
  connectionId: string,
  input: Partial<LlmConnectionInput>,
): Promise<LlmConnection> {
  return request<LlmConnection>(`/api/v1/llm/connections/${encodeURIComponent(connectionId)}`, {
    method: 'PATCH',
    body: { ...input },
  });
}

export function deleteLlmConnection(connectionId: string): Promise<void> {
  return request<void>(`/api/v1/llm/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
  });
}

/** `null` switches back to the studio model from server env. */
export function setActiveLlmConnection(
  connectionId: string | null,
): Promise<{ active_connection_id: string | null }> {
  return request<{ active_connection_id: string | null }>('/api/v1/llm/preferences', {
    method: 'PUT',
    body: { connection_id: connectionId },
  });
}

/** Probes a saved connection or unsaved form values before the user picks it. */
export function testLlmConnection(
  input: LlmConnectionTestInput,
): Promise<LlmConnectionTestResult> {
  return request<LlmConnectionTestResult>('/api/v1/llm/connections/test', {
    method: 'POST',
    body: { ...input },
  });
}
