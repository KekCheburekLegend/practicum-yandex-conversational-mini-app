/**
 * Shared frontend contract types for the Chat Shell and mini-apps.
 *
 * The backend is evolving independently, so most objects keep an index
 * signature. Fields that are guaranteed by the current API are documented as
 * required; everything else is optional and should be treated defensively.
 */

/**
 * Mini-app ids are open strings: the platform registry is manifest-driven, so
 * membership is enforced at runtime by `isAppId` (frontend) and by
 * `GET /api/v1/apps` (backend) instead of a hard-coded union.
 */
export type AppId = string;

export type JsonObject = Record<string, unknown>;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/* -------------------------------------------------------------------------- */
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: string;
  [key: string]: unknown;
}

/** Current shape of POST /api/v1/auth/guest, /register and /login. */
export interface AuthResponse {
  status: string;
  user: User;
}

/* -------------------------------------------------------------------------- */
/* UI schema / shared session envelope                                        */
/* -------------------------------------------------------------------------- */

/**
 * UI schema returned next to every mini-app state. It is intentionally
 * permissive: runtime validation belongs to the renderer (`inspectSchema`).
 */
export interface UiSchema {
  schema_version: string;
  app_id: string;
  nodes: unknown[];
  [key: string]: unknown;
}

export interface StateEnvelope<TPayload = JsonObject> {
  session_id: string;
  conversation_id?: string | null;
  app_id: string;
  app_version: string;
  state_schema_version: string;
  state_version: number;
  updated_at: string;
  payload: TPayload;
  [key: string]: unknown;
}

/**
 * A confirmation created by an action that needs an explicit user decision.
 * The backend currently returns a plain object; only `id` is broadly useful.
 */
export interface Confirmation {
  id?: string;
  action?: string;
  [key: string]: unknown;
}

/** Response of a mini-app view call: current state plus its rendered schema. */
export interface SessionResponse<TState, TConfirmation = Confirmation> {
  state: TState;
  ui_schema: UiSchema;
  confirmation?: TConfirmation | null;
  [key: string]: unknown;
}

/** Action and confirmation responses share the view envelope. */
export type ActionResponse<TState, TConfirmation = Confirmation> =
  SessionResponse<TState, TConfirmation>;
export type ConfirmResponse<TState, TConfirmation = Confirmation> =
  SessionResponse<TState, TConfirmation>;

/** Response of the planner/research-board handoff endpoints. */
export interface HandoffResponse<TState> {
  state: TState;
  app_id?: string;
  session_id?: string;
  conversation_id?: string;
  state_version?: number;
  result?: unknown;
  [key: string]: unknown;
}

export interface AuditEvent {
  [key: string]: unknown;
}

export interface AuditResponse {
  events: AuditEvent[];
}

/* -------------------------------------------------------------------------- */
/* Chat                                                                      */
/* -------------------------------------------------------------------------- */

export interface RouteMessageInput {
  query: string;
  conversation_id?: string | null;
  dataset_id?: string | null;
  manual_app_id?: AppId | string | null;
  /**
   * Files the user attached in the assistant. Text is extracted in the
   * browser; the backend treats it as untrusted data and only feeds it to the
   * model, never executing it.
   */
  attachments?: Array<{
    name: string;
    mime?: string;
    size?: number;
    text: string;
  }>;
  /** Active mini-app context so the assistant can answer about the canvas. */
  context?: {
    app_id?: AppId | string | null;
    session_id?: string | null;
    state_version?: number | null;
    view?: string | null;
    /** The user explicitly started a new session: never reopen an older one. */
    new_session?: boolean;
  };
}

export interface RouteInspection {
  model?: string;
  confidence?: number | null;
  scores?: Record<string, number> | null;
  reason?: string | null;
  latency_ms?: number | null;
  [key: string]: unknown;
}

export interface RouteResponse {
  conversation_id: string;
  message_id: string | number;
  assistant_message_id?: string | number;
  route_trace_id: number;
  status: string;
  app_id: string | null;
  candidates: string[];
  launch_endpoint: string | null;
  /** Session the shell should reopen for the routed app. */
  session_id?: string | null;
  state_version?: number | null;
  /** Deterministic or AI answer for a regular chat turn. */
  answer?: string | null;
  /**
   * What the turn is for: `question`, `open_app` (navigation command) or
   * `new_session` (shell action). Computed deterministically by the backend.
   */
  intent?: 'question' | 'open_app' | 'new_session' | string;
  inspect: RouteInspection;
  [key: string]: unknown;
}

/* -------------------------------------------------------------------------- */
/* AI agent collaboration                                                    */
/* -------------------------------------------------------------------------- */

export interface CollaborateRequest {
  app_id: AppId;
  session_id: string;
  /**
   * Version the client saw. Omit to let the server use the current one: the
   * mini-app still enforces optimistic locking when an operation is applied.
   */
  expected_version?: number | null;
  user_instruction: string;
  agent_id?: string | null;
  /**
   * `false` only proposes operations. The UI sends `true`, because the backend
   * already routes critical operations through its confirmation gate instead
   * of applying them directly.
   */
  auto_apply_safe?: boolean;
}

export interface CollaborateOperation {
  operation: unknown;
  rationale?: string;
}

export interface CollaborateResponse {
  status: string;
  agent_id: string;
  reply_text: string;
  state_version: number;
  applied_operations: CollaborateOperation[];
  pending_confirmations: Array<{
    confirmation_id?: string | null;
    operation: unknown;
    rationale?: string;
    expected_version?: number;
  }>;
  rejected_operations: Array<{ operation: unknown; error?: string; rationale?: string }>;
  proposed_operations: CollaborateOperation[];
  warnings: string[];
  handoff_to_app: string | null;
}

/** Структурированный результат агента, сохранённый рядом с сообщением в истории. */
export interface StoredAgentPayload extends CollaborateResponse {
  /** Приложение, в котором выполнялась операция; добавляет эндпоинт ассистента. */
  app_id?: string;
}

/** POST /api/v1/assistant body: one composer for questions and actions. */
export interface AssistantInput extends RouteMessageInput {
  mode: 'ask' | 'act';
}

/**
 * Unified assistant response. It mirrors the route response and adds what the
 * turn actually did: `answer`, `navigation`, `action`, `new_session`,
 * `manual_selection` or `no_session`.
 */
export interface AssistantResponse extends RouteResponse {
  kind: string;
  reply_text?: string;
  /** Setup hint, e.g. the app has no session yet. */
  hint?: string | null;
  agent?: CollaborateResponse | null;
}

/* -------------------------------------------------------------------------- */
/* Shared runtime handoff                                                    */
/* -------------------------------------------------------------------------- */

/** POST /api/v1/runtime/handoff body. */
export interface RuntimeHandoffInput {
  app_id: AppId | string;
  session_id: string;
  version?: number;
}

/** Response of the shared runtime handoff endpoint. */
export interface RuntimeHandoffResponse {
  app_id?: string;
  session_id?: string;
  conversation_id?: string;
  state_version?: number;
  message_id?: string | number;
  result?: unknown;
  [key: string]: unknown;
}

/** Compact session reference attached to a conversation summary/history. */
export interface ConversationSessionSummary {
  session_id: string;
  app_id: AppId | string;
  current_version?: number;
  status?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at?: string;
  /** Last session launched in this conversation, if any. */
  active_session_id?: string | null;
  sessions?: ConversationSessionSummary[];
  [key: string]: unknown;
}

/** GET /api/v1/conversations response envelope. */
export interface ConversationListResponse {
  conversations: ConversationSummary[];
}

/** Trace fields embedded into history messages by the runtime. */
export interface ConversationHistoryInspect {
  route_trace_id?: number | null;
  model_version?: string | null;
  status?: string;
  selected_app?: string | null;
  candidates?: string[] | null;
  confidence?: number | null;
  scores?: Record<string, number> | null;
  reason?: string | null;
  latency_ms?: number | null;
  [key: string]: unknown;
}

export interface ChatMessage {
  /** Canonical id; `getConversationHistory` normalizes `message_id` into it. */
  id: string | number;
  message_id?: string | number;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system' | string;
  content: string;
  dataset_id?: string | null;
  app_session_id?: string | null;
  state_version?: number | null;
  handoff_payload?: unknown;
  /** Структурированный результат ИИ-агента; восстанавливает карточку после перезагрузки. */
  agent_payload?: StoredAgentPayload | null;
  /** Query of the user message this studio turn responds to. */
  source_query?: string | null;
  inspect?: ConversationHistoryInspect | null;
  created_at?: string;
  [key: string]: unknown;
}

export interface ConversationHistory extends ConversationSummary {
  messages: ChatMessage[];
}

/* -------------------------------------------------------------------------- */
/* Data Explorer                                                             */
/* -------------------------------------------------------------------------- */

export type DataExplorerFixture = 'sales.csv' | 'sales.json';

export type Scalar = string | number | boolean | null;

export interface ExplorerFilter {
  column: string;
  operator: 'eq' | 'contains' | 'gte' | 'lte';
  value: Scalar;
}

export interface ExplorerWhatIf {
  column: string;
  operation?: 'multiply';
  value: number;
}

export interface DataExplorerConfiguration {
  filters?: ExplorerFilter[];
  group_by?: string | null;
  what_if?: ExplorerWhatIf | null;
  [key: string]: unknown;
}

export interface DatasetInfo {
  dataset_id: string;
  filename: string;
  sha256: string;
  s3_key: string;
  algorithm_version?: string;
  [key: string]: unknown;
}

export interface DataExplorerPayload extends JsonObject {
  dataset: DatasetInfo;
  configuration?: DataExplorerConfiguration;
  [key: string]: unknown;
}

export interface DataExplorerData {
  columns: string[];
  rows: unknown[][];
  [key: string]: unknown;
}

export interface DataExplorerConfirmation extends Confirmation {
  id: string;
  status?: 'pending' | 'executed' | 'rejected' | 'stale';
  expected_version?: number;
  operation?: { action?: string; [key: string]: unknown };
  reset?: boolean;
  export?: { filename?: string; payload?: unknown };
}

export type DataExplorerCriticalAction = 'reset_configuration' | 'export';

export type DataExplorerSession = SessionResponse<
  StateEnvelope<DataExplorerPayload>,
  DataExplorerConfirmation
> & {
  data: DataExplorerData;
};

/* -------------------------------------------------------------------------- */
/* Project Planner                                                           */
/* -------------------------------------------------------------------------- */

export interface PlanTask {
  id: string;
  title: string;
  assignee?: string;
  duration_days: number;
  [key: string]: unknown;
}

export interface PlanDependency {
  id: string;
  from_task_id: string;
  to_task_id: string;
  relation?: 'finish_to_start' | 'start_to_start';
  lag_days?: number;
  [key: string]: unknown;
}

export interface Plan {
  title: string;
  target_deadline_day?: number | null;
  tasks?: PlanTask[];
  dependencies?: PlanDependency[];
  [key: string]: unknown;
}

/** Fixtures exposed by `fixtures/project-planner/` and accepted by the backend. */
export type ProjectPlannerFixture =
  | 'web-release'
  | 'sprint-clean'
  | 'deadline-conflict'
  | 'cycle-conflict'
  | 'overlap-conflict';

export type PlannerInput =
  | { kind: 'fixture'; fixture: ProjectPlannerFixture }
  | { kind: 'structured'; plan: Plan };

/** POST /api/project-planner/sessions body (backend `Launch`). */
export interface ProjectPlannerLaunchInput {
  conversation_id: string;
  input: PlannerInput;
}

export type PlannerOperation =
  | { action: 'add_task' | 'update_task'; task: PlanTask }
  | { action: 'add_dependency'; dependency: PlanDependency }
  | { action: 'remove_dependency'; dependency_id: string }
  | { action: 'set_deadline'; target_deadline_day: number | null }
  | { action: 'delete_task'; task_id: string }
  | { action: 'bulk_shift_durations'; task_ids: string[]; delta_days: number }
  | { action: 'export' };

/**
 * Pending/resolved confirmation returned by the planner action endpoint.
 *
 * Critical actions answer with `202` and the *current* state version plus this
 * object; approving an `export` adds an `export` envelope to the result.
 */
export interface ProjectPlannerConfirmation extends Confirmation {
  id: string;
  status?: 'pending' | 'executed' | 'rejected' | 'stale';
  expected_version?: number;
  operation?: PlannerOperation;
  export?: StateEnvelope<Plan>;
}

export type PlannerSession = SessionResponse<StateEnvelope<Plan>, ProjectPlannerConfirmation>;

/** Alias kept for call sites that prefer the full app name. */
export type ProjectPlannerSession = PlannerSession;

export type ProjectPlannerHandoff = HandoffResponse<StateEnvelope<Plan>>;

/* -------------------------------------------------------------------------- */
/* Research Board                                                            */
/* -------------------------------------------------------------------------- */

export interface ResearchClaim {
  id: string;
  text: string;
  [key: string]: unknown;
}

export interface ResearchSource {
  id: string;
  title: string;
  url: string;
  [key: string]: unknown;
}

export interface ResearchEvidence {
  id: string;
  source_id: string;
  excerpt: string;
  locator?: string | null;
  [key: string]: unknown;
}

export interface ResearchLink {
  id: string;
  from_type?: 'evidence' | 'claim';
  from_id: string;
  to_claim_id: string;
  relation: 'supports' | 'contradicts';
  [key: string]: unknown;
}

export interface ResearchResolution {
  status: 'open' | 'resolved';
  note?: string | null;
}

export interface ResearchContradiction {
  link_id: string;
  resolution: ResearchResolution;
}

export interface ResearchBoard {
  title: string;
  claims?: ResearchClaim[];
  sources?: ResearchSource[];
  evidence?: ResearchEvidence[];
  links?: ResearchLink[];
  resolutions?: ResearchContradiction[];
  [key: string]: unknown;
}

export type ResearchBoardInput =
  | { kind: 'fixture'; fixture: 'urban-trees' }
  | { kind: 'structured'; board: ResearchBoard };

/** POST /api/research-board/sessions body (backend `Launch`). */
export interface ResearchBoardLaunchInput {
  conversation_id: string;
  input: ResearchBoardInput;
}

export type ResearchBoardFilter =
  | 'Все'
  | 'Без подтверждения'
  | 'С противоречиями'
  | 'Без источников';

export type ResearchBoardOperation =
  | { action: 'add_claim' | 'update_claim'; claim: ResearchClaim }
  | { action: 'add_source' | 'update_source'; source: ResearchSource }
  | { action: 'add_evidence' | 'update_evidence'; evidence: ResearchEvidence }
  | { action: 'add_link'; link: ResearchLink }
  | { action: 'remove_link'; link_id: string }
  | { action: 'set_resolution'; link_id: string; resolution: ResearchResolution }
  | { action: 'delete_claim'; claim_id: string }
  | { action: 'bulk_delete_links'; link_ids: string[] }
  | { action: 'export' };

export type ResearchBoardSession = SessionResponse<StateEnvelope<ResearchBoard>>;

export type ResearchBoardHandoff = HandoffResponse<StateEnvelope<ResearchBoard>>;

/* -------------------------------------------------------------------------- */
/* Registry                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Compact app metadata from `GET /api/v1/apps`. Backend manifest summaries use
 * `title`; `name` is kept for local fallbacks and normalized by `listApps`.
 */
export interface AppInfo {
  app_id: AppId | string;
  name?: string;
  title?: string;
  description?: string;
  launch_endpoint?: string;
  [key: string]: unknown;
}

export interface AppListResponse {
  apps: AppInfo[];
}

export type ConfirmationDecision = 'approve' | 'reject';

/* -------------------------------------------------------------------------- */
/* User LLM connections                                                       */
/* -------------------------------------------------------------------------- */

export interface LlmConnection {
  id: string;
  name: string;
  base_url: string;
  model: string;
  api_key_masked: string | null;
  has_api_key: boolean;
  temperature: number | null;
  max_tokens: number | null;
  extra_body: JsonObject | null;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface StudioModelInfo {
  enabled: boolean;
  model: string;
  base_url: string | null;
}

export interface LlmConnectionsResponse {
  connections: LlmConnection[];
  active_connection_id: string | null;
  studio: StudioModelInfo;
}

export interface LlmConnectionInput {
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  temperature?: number | null;
  max_tokens?: number | null;
  extra_body?: JsonObject | null;
}

export interface LlmConnectionTestInput {
  connection_id?: string;
  base_url?: string;
  model?: string;
  api_key?: string;
  temperature?: number | null;
  max_tokens?: number | null;
  extra_body?: JsonObject | null;
}

export interface LlmConnectionTestResult {
  ok: boolean;
  latency_ms: number;
  model: string | null;
  supports_tools: boolean | null;
  error: string | null;
}
