import type {
  AppInfo,
  AppListResponse,
  AuditResponse,
  AuthResponse,
  ConfirmationDecision,
  ConversationHistory,
  ConversationSummary,
  DataExplorerConfiguration,
  DataExplorerFixture,
  DataExplorerPayload,
  DataExplorerSession,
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
  StateEnvelope,
  User,
} from './types';

const DEFAULT_API_BASE_URL = 'http://127.0.0.1:8000';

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

/* -------------------------------------------------------------------------- */
/* Chat                                                                      */
/* -------------------------------------------------------------------------- */

export function routeMessage(input: RouteMessageInput): Promise<RouteResponse> {
  return request<RouteResponse>('/api/v1/chat/route', {
    method: 'POST',
    body: { ...input },
  });
}

export function getInspect(traceId: string | number): Promise<unknown> {
  return request<unknown>(`/api/v1/inspect/${encodeURIComponent(String(traceId))}`);
}

/**
 * Conversation history routes are planned but not mounted on the current dev
 * backend. A 404 is surfaced as a normal `ApiError` for the caller to handle.
 */
export function listConversations(): Promise<ConversationSummary[]> {
  return request<ConversationSummary[]>('/api/v1/conversations');
}

export function getConversationHistory(id: string): Promise<ConversationHistory> {
  return request<ConversationHistory>(`/api/v1/conversations/${encodeURIComponent(id)}`);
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
 * Confirms or rejects a planner action. The current planner `Decision` model
 * accepts only `{ decision }`; `expectedVersion` is optional and is sent only
 * when supplied (future/backport compatibility with the research board).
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

/**
 * Fetches the app registry. The endpoint is not implemented yet, so this
 * currently throws `ApiError` (404). Callers should catch that and use a local
 * fallback until the registry is deployed. Both `AppInfo[]` and `{ apps }`
 * response envelopes are accepted.
 */
export async function listApps(): Promise<AppInfo[]> {
  const response = await request<AppInfo[] | AppListResponse>('/api/v1/apps');
  if (Array.isArray(response)) return response;
  if (response && Array.isArray(response.apps)) return response.apps;
  throw new Error('Unexpected registry response: expected AppInfo[] or { apps: AppInfo[] }');
}
