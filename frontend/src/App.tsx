import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import styles from './App.module.css';
import { JsonTree } from './JsonTree';
import { appIconName, StudioIcon } from './StudioIcon';
import { AuthPanel } from './auth/AuthPanel';
import { AppearancePanel } from './settings/AppearancePanel';
import { ModelsPanel } from './settings/ModelsPanel';
import { useAppearance } from './settings/useAppearance';
import { CatFace, CatMascot } from './cats/CatMascot';
import {
  getConversationHistory,
  getInspect,
  me,
  ApiError,
  confirmDataExplorer,
  confirmProjectPlanner,
  confirmResearchBoard,
  deleteConversation,
  getAgentsStatus,
  getSessionAudit,
  listConversations,
  logout,
  rollbackSession,
  routeMessage,
  sendAssistant,
  type AgentsStatus,
} from './api';
import type {
  AppId,
  AssistantResponse,
  ChatMessage,
  ConfirmationDecision,
  ConversationHistory,
  ConversationHistoryInspect,
  ConversationSessionSummary,
  ConversationSummary,
  RouteResponse,
  User,
} from './api/types';
import { DEFAULT_APP_ID, getMiniApp, isAppId, miniAppRegistry } from './apps/registry';
import { miniAppConfigs } from './apps/catalog';
import { fetchMiniAppSession } from './apps/sessions';
import { AgentRunCard, type AgentRun } from './apps/AgentRunCard';
import {
  isCollaborateResult,
  settlePendingConfirmation,
  type CollaborateResult,
  type ConfirmationOutcome,
} from './apps/agent';
import {
  describeError,
  toMiniAppSession,
  type MiniAppCommand,
  type MiniAppDisplayMode,
  type MiniAppSession,
  type MiniAppStatus,
} from './apps/types';
import type { Inspection } from './renderer/schema';
import type { UIAction } from './renderer/SchemaRenderer';

type ConnectionState = 'checking' | 'online' | 'offline' | 'unauthenticated';
type ChatRole = 'user' | 'studio';
type ConversationGroupKey = 'today' | 'yesterday' | 'week' | 'earlier';

interface RouteInfo {
  status: string;
  appId: AppId | null;
  candidates: AppId[];
  confidence?: number | null;
  latencyMs?: number | null;
  reason?: string | null;
  traceId?: number | null;
}

interface ChatMessageView {
  id: string;
  role: ChatRole;
  content: string;
  appId?: AppId;
  /** Session the message was produced by, for reopening that exact session. */
  sessionId?: string;
  /** State version shown in the message card. */
  stateVersion?: number;
  candidates?: AppId[];
  /** Query that produced this route message; used for manual re-routing. */
  query?: string;
  route?: RouteInfo;
  handoff?: unknown;
  /** Files the user attached to this turn (name and byte size). */
  attachments?: ChatAttachmentMeta[];
  /** Inline agent run, when the assistant acted on the mini-app state. */
  agent?: AgentRun;
  /** What the unified assistant did: answer, navigation, action, no_session… */
  kind?: string;
}

type ChatAttachmentMeta = { name: string; size: number };

/** Text extracted in the browser from an attached file. */
type ChatAttachmentInput = ChatAttachmentMeta & { mime: string; text: string };

const ATTACHMENT_MAX_BYTES = 256 * 1024;
const ATTACHMENT_MAX_CHARS = 40_000;
const ATTACHMENT_ACCEPT = '.csv,.tsv,.json,.md,.txt,.log';

function formatBytes(size: number): string {
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} КБ`;
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
}

interface ConversationView {
  id: string;
  remoteId: string | null;
  title: string;
  createdAt: string;
  messages: ChatMessageView[];
  sessions: ConversationSessionSummary[];
  activeSessionId: string | null;
  /**
   * Per-app selected session; several sessions of one app may coexist.
   * `null` means "start a new session" and is set when a route message is
   * opened, so an older session is not reused by mistake.
   */
  selectedSessionByApp: Partial<Record<AppId, string | null>>;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface AppInspectState {
  schema?: Inspection;
  action?: UIAction;
}

const CONVERSATION_GROUPS: Record<ConversationGroupKey, string> = {
  today: 'Сегодня',
  yesterday: 'Вчера',
  week: 'Последние 7 дней',
  earlier: 'Ранее',
};

// The switch glyph has no reliable monospace coverage on Windows, where the
// status bar and <kbd> hints render with a monospace stack.
const INSPECT_HINT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  ? '⌘I'
  : 'Ctrl+I';

type QuickStart = {
  appId: AppId;
  title: string;
  /** Concrete prompt written into the composer when the card is used. */
  prompt: string;
  blurb: string;
};

// Cards come from each app's own config: a new plugin gets a first-run card
// without touching the shell.
const QUICK_STARTS: QuickStart[] = miniAppConfigs.flatMap((config) =>
  config.quickStart ? [{ appId: config.appId, ...config.quickStart }] : [],
);

function newConversation(): ConversationView {
  return {
    id: crypto.randomUUID(),
    remoteId: null,
    title: 'Новый диалог',
    createdAt: new Date().toISOString(),
    messages: [],
    sessions: [],
    activeSessionId: null,
    selectedSessionByApp: {},
    loaded: true,
    loading: false,
    error: null,
  };
}

function conversationFromSummary(summary: ConversationSummary): ConversationView {
  return {
    id: summary.id,
    remoteId: summary.id,
    title: summary.title,
    createdAt: summary.created_at ?? new Date().toISOString(),
    messages: [],
    sessions: summary.sessions ?? [],
    activeSessionId: summary.active_session_id ?? null,
    selectedSessionByApp: {},
    loaded: false,
    loading: false,
    error: null,
  };
}

function appIdFromValue(value: unknown): AppId | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = (value as { app_id?: unknown }).app_id;
  return isAppId(candidate) ? candidate : null;
}

function sessionIdFromValue(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = (value as { session_id?: unknown }).session_id;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

function routeFromResponse(response: RouteResponse): RouteInfo {
  return {
    status: response.status,
    appId: isAppId(response.app_id) ? response.app_id : null,
    candidates: response.candidates.filter(isAppId),
    confidence: response.inspect.confidence,
    latencyMs: response.inspect.latency_ms,
    reason: response.inspect.reason,
    traceId: response.route_trace_id,
  };
}

function routeFromHistory(inspect: ConversationHistoryInspect): RouteInfo {
  return {
    status: inspect.status ?? 'unknown',
    appId: isAppId(inspect.selected_app) ? inspect.selected_app : null,
    candidates: Array.isArray(inspect.candidates)
      ? inspect.candidates.filter(isAppId)
      : [],
    confidence: inspect.confidence,
    latencyMs: inspect.latency_ms,
    reason: inspect.reason,
    traceId: inspect.route_trace_id,
  };
}

function routeMessageView(response: RouteResponse, query: string, id: string): ChatMessageView {
  const route = routeFromResponse(response);
  const app = getMiniApp(route.appId);
  let content = `Статус маршрута: ${response.status}.`;
  if (response.status === 'matched' && app) {
    content = typeof response.answer === 'string' && response.answer.trim()
      ? response.answer
      : `Маршрут определён: ${app.name}.`;
  } else if (response.status === 'manual_selection') {
    content = 'Не удалось уверенно выбрать приложение. Уточните вариант вручную:';
  } else if (response.status === 'chat') {
    content = typeof response.answer === 'string' && response.answer.trim()
      ? response.answer
      : 'Опишите задачу для Research Board, Project Planner или Data Explorer.';
  }
  return {
    id,
    role: 'studio',
    content,
    appId: response.status === 'matched' ? route.appId ?? undefined : undefined,
    sessionId: response.status === 'matched' && typeof response.session_id === 'string'
      ? response.session_id
      : undefined,
    stateVersion: response.status === 'matched' && typeof response.state_version === 'number'
      ? response.state_version
      : undefined,
    candidates: response.status === 'manual_selection' ? route.candidates : undefined,
    query,
    route,
  };
}

function assistantMessageView(response: AssistantResponse, query: string, id: string): ChatMessageView {
  const base = routeMessageView(response, query, id);
  const appId = isAppId(response.app_id) ? response.app_id : undefined;
  const content = (response.reply_text ?? '').trim() || base.content;

  if (response.kind === 'action') {
    const result = response.agent ?? undefined;
    return {
      ...base,
      content,
      appId: appId ?? base.appId,
      kind: response.kind,
      sessionId: typeof response.session_id === 'string' ? response.session_id : base.sessionId,
      stateVersion: typeof response.state_version === 'number'
        ? response.state_version
        : base.stateVersion,
      agent: result ? { state: 'done', instruction: query, result } : undefined,
    };
  }

  if (response.kind === 'no_session') {
    return {
      ...base,
      content,
      appId,
      kind: response.kind,
      sessionId: undefined,
      stateVersion: undefined,
      candidates: undefined,
      route: base.route ? { ...base.route, status: 'matched' } : base.route,
    };
  }

  if (response.kind === 'navigation' || response.kind === 'new_session') {
    return {
      ...base,
      content,
      appId,
      kind: response.kind,
      sessionId: response.kind === 'new_session' ? undefined : base.sessionId,
    };
  }

  return { ...base, content, kind: response.kind };
}

/**
 * Восстанавливает карточку агента из структурированного payload в истории.
 * В старых payload может не быть новых массивов — нормализуем их здесь.
 */
function agentRunFromPayload(
  payload: unknown,
  instruction: string | undefined,
): AgentRun | undefined {
  if (!isCollaborateResult(payload)) return undefined;
  const stored = payload as CollaborateResult;
  const result: CollaborateResult = {
    ...stored,
    state_version: typeof stored.state_version === 'number' ? stored.state_version : 1,
    applied_operations: Array.isArray(stored.applied_operations) ? stored.applied_operations : [],
    pending_confirmations: Array.isArray(stored.pending_confirmations)
      ? stored.pending_confirmations
      : [],
    rejected_operations: Array.isArray(stored.rejected_operations) ? stored.rejected_operations : [],
    proposed_operations: Array.isArray(stored.proposed_operations)
      ? stored.proposed_operations
      : [],
    warnings: Array.isArray(stored.warnings) ? stored.warnings : [],
    handoff_to_app: stored.handoff_to_app ?? null,
  };
  return { state: 'done', instruction: instruction ?? '', result };
}

function historyMessageToView(message: ChatMessage, index: number): ChatMessageView {
  const role: ChatRole = message.role === 'user' ? 'user' : 'studio';
  const route = message.inspect ? routeFromHistory(message.inspect) : undefined;
  const handoffApp = appIdFromValue(message.handoff_payload);
  const agentApp = appIdFromValue(message.agent_payload);
  const appId = handoffApp ?? agentApp ?? route?.appId ?? undefined;
  return {
    id: `history-${String(message.id ?? index)}`,
    role,
    content: message.content || (message.handoff_payload != null ? 'Итог mini-app сохранён в чат.' : ''),
    appId,
    sessionId: message.app_session_id ?? undefined,
    stateVersion: typeof message.state_version === 'number' ? message.state_version : undefined,
    query: message.source_query ?? undefined,
    route,
    handoff: message.handoff_payload ?? undefined,
    agent: agentRunFromPayload(message.agent_payload, message.source_query ?? undefined),
  };
}

function mergeHistory(
  conversation: ConversationView,
  history: ConversationHistory,
): ConversationView {
  const sessions = history.sessions ?? [];
  return {
    ...conversation,
    remoteId: history.id || conversation.remoteId,
    title: history.title || conversation.title,
    createdAt: history.created_at ?? conversation.createdAt,
    messages: history.messages.map(historyMessageToView),
    sessions,
    activeSessionId: history.active_session_id ?? sessions.at(-1)?.session_id ?? null,
    loaded: true,
    loading: false,
    error: null,
  };
}

/**
 * Resolves which session of `appId` the canvas shows.
 *
 * One conversation may hold several sessions of the same app (the backend
 * creates a fresh `AppSession` for every launch). The explicit per-app choice
 * wins; `null` means the app must be launched from scratch; otherwise fall back
 * to the newest session of that app, which is what a repeat launch produces.
 */
function resolveSessionRef(
  conversation: ConversationView,
  appId: AppId,
): ConversationSessionSummary | undefined {
  const selected = conversation.selectedSessionByApp[appId];
  if (selected === null) return undefined;
  const candidates = conversation.sessions.filter((item) => item.app_id === appId);
  if (selected) {
    // A session opened from a chat message stays selectable even if the
    // compact conversation summary no longer lists it.
    return candidates.find((item) => item.session_id === selected)
      ?? { session_id: selected, app_id: appId };
  }
  return candidates.at(-1);
}

/** Session that was active when the conversation was last used. */
function lastSessionOf(
  conversation: ConversationView,
): ConversationSessionSummary | undefined {
  const active = conversation.activeSessionId;
  return conversation.sessions.find((item) => item.session_id === active)
    ?? conversation.sessions.at(-1);
}

function upsertSession(
  sessions: ConversationSessionSummary[],
  session: MiniAppSession,
): ConversationSessionSummary[] {
  const reference: ConversationSessionSummary = {
    session_id: session.session_id,
    app_id: session.app_id,
    current_version: session.state_version,
    status: 'active',
  };
  if (!sessions.some((item) => item.session_id === session.session_id)) {
    return [...sessions, reference];
  }
  return sessions.map((item) =>
    item.session_id === session.session_id ? { ...item, ...reference } : item,
  );
}

function routeStatusLabel(status: string): string {
  if (status === 'matched') return 'matched';
  if (status === 'manual_selection') return 'manual_selection';
  if (status === 'chat') return 'chat';
  if (status === 'pending') return 'pending';
  return status;
}

function projectInitials(value: string): string {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'OB';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
}

function dayStamp(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function groupForDate(isoDate: string, now = new Date()): ConversationGroupKey {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'earlier';
  const difference = Math.round((dayStamp(now) - dayStamp(parsed)) / 86_400_000);
  if (difference <= 0) return 'today';
  if (difference === 1) return 'yesterday';
  if (difference <= 7) return 'week';
  return 'earlier';
}

function groupConversations(
  conversations: ConversationView[],
): Array<{ key: ConversationGroupKey; label: string; items: ConversationView[] }> {
  const order: ConversationGroupKey[] = ['today', 'yesterday', 'week', 'earlier'];
  const buckets = new Map<ConversationGroupKey, ConversationView[]>();
  order.forEach((key) => buckets.set(key, []));
  conversations.forEach((conversation) => {
    buckets.get(groupForDate(conversation.createdAt))?.push(conversation);
  });
  return order
    .map((key) => ({ key, label: CONVERSATION_GROUPS[key], items: buckets.get(key) ?? [] }))
    .filter((group) => group.items.length > 0);
}

function formatConversationTime(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatConversationDay(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short' }).format(date);
}

/** Loads the server-side route trace so Inspect shows scores and arguments. */
function TraceDetails({ traceId }: { traceId?: number | null }) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; data: unknown }>({
    loading: false,
    error: null,
    data: null,
  });

  useEffect(() => {
    if (traceId == null) return;
    let active = true;
    setState({ loading: true, error: null, data: null });
    getInspect(traceId)
      .then((data) => {
        if (active) setState({ loading: false, error: null, data });
      })
      .catch((failure) => {
        if (active) setState({ loading: false, error: describeError(failure), data: null });
      });
    return () => {
      active = false;
    };
  }, [traceId]);

  if (traceId == null) return <p className={styles.inspectMuted}>Trace ещё не создан.</p>;
  if (state.loading) return <p className={styles.inspectMuted}>Загружаю trace…</p>;
  if (state.error) return <p className={styles.inspectErrors}>{state.error}</p>;
  if (state.data == null) return <p className={styles.inspectMuted}>Нет данных trace.</p>;
  return <JsonTree value={state.data} name="route_trace" />;
}

function InspectorDrawer({
  open,
  route,
  inspect,
  session,
  appId,
  appName,
  status,
  connection,
  agents,
  onRestored,
  onClose,
}: {
  open: boolean;
  route: RouteInfo | null;
  inspect?: AppInspectState;
  session: MiniAppSession | null;
  appId: AppId;
  appName: string;
  status?: MiniAppStatus;
  connection: ConnectionState;
  agents: AgentsStatus | null;
  onRestored: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  const schema = inspect?.schema;
  const action = inspect?.action;
  return (
    <aside className={styles.inspector} aria-label="Инспектор">
      <header className={styles.drawerHeader}>
        <div>
          <span className={styles.eyebrow}>Разработка</span>
          <h2>Инспектор</h2>
        </div>
        <div className={styles.drawerHeaderActions}>
          <kbd>{INSPECT_HINT}</kbd>
          <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Закрыть инспектор">
            <StudioIcon name="close" />
          </button>
        </div>
      </header>
      <div className={styles.inspectorBody}>
        <section className={styles.inspectSection}>
          <h3>Маршрут</h3>
          <dl className={styles.inspectGrid}>
            <div><dt>Статус</dt><dd>{route ? routeStatusLabel(route.status) : '—'}</dd></div>
            <div><dt>Приложение</dt><dd>{appName}</dd></div>
            <div>
              <dt>Уверенность</dt>
              <dd>{typeof route?.confidence === 'number' ? `${Math.round(route.confidence * 100)}%` : '—'}</dd>
            </div>
            <div>
              <dt>Задержка</dt>
              <dd>{typeof route?.latencyMs === 'number' ? `${route.latencyMs} мс` : '—'}</dd>
            </div>
            <div><dt>Trace</dt><dd>{route?.traceId != null ? `#${route.traceId}` : '—'}</dd></div>
            <div><dt>Соединение</dt><dd>{connection}</dd></div>
          </dl>
        </section>

        <section className={styles.inspectSection}>
          <h3>Трассировка маршрута</h3>
          <TraceDetails traceId={route?.traceId} />
        </section>

        <section className={styles.inspectSection}>
          <h3>Сессия</h3>
          <dl className={styles.inspectGrid}>
            <div><dt>ID сессии</dt><dd className={styles.mono}>{session?.session_id ?? '—'}</dd></div>
            <div><dt>state_version</dt><dd>{session ? session.state_version : '—'}</dd></div>
            <div><dt>app_version</dt><dd>{session?.app_version ?? '—'}</dd></div>
            <div><dt>Схема</dt><dd>{schema ? (schema.valid ? 'валидна' : `ошибок: ${schema.errors.length}`) : '—'}</dd></div>
            <div><dt>Причина</dt><dd>{route?.reason ?? '—'}</dd></div>
          </dl>
          {status && status.metrics.length > 0 && (
            <div className={styles.inspectMetrics}>
              {status.metrics.map((metric) => (
                <span key={metric.label} data-tone={metric.tone ?? 'default'}>
                  <span>{metric.label}</span>
                  <strong>{metric.value}</strong>
                </span>
              ))}
            </div>
          )}
        </section>

        <section className={styles.inspectSection}>
          <h3>Проверка</h3>
          {schema ? (
            schema.valid
              ? <p className={styles.inspectOk}>Схема прошла проверку Ajv и графовых инвариантов.</p>
              : <ul className={styles.inspectErrors}>
                  {schema.errors.slice(0, 12).map((error, index) => (
                    <li key={index}><code>{error.path}</code> — {error.message}</li>
                  ))}
                </ul>
          ) : <p className={styles.inspectMuted}>Схема ещё не получена.</p>}
        </section>

        <section className={styles.inspectSection}>
          <h3>Схема / JSON</h3>
          {schema ? <JsonTree value={schema} name="inspection" /> : <p className={styles.inspectMuted}>Нет данных схемы.</p>}
        </section>

        <section className={styles.inspectSection}>
          <h3>Последнее действие</h3>
          {action
            ? <JsonTree value={action} name="action" />
            : <p className={styles.inspectMuted}>Действия ещё не отправлялись.</p>}
        </section>

        {appId && session && (
          <VersionHistory
            appId={appId}
            session={session}
            onRestored={onRestored}
          />
        )}

        <section className={styles.inspectSection}>
          <h3>ИИ-агенты</h3>
          {agents?.enabled ? (
            agents.agents.length > 0 ? (
              <ul className={styles.agentsList}>
                {agents.agents.map((agent, index) => (
                  <li key={agent.agent_id ?? index}>
                    <strong>{agent.agent_id ?? `agent-${index + 1}`}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.inspectMuted}>Совместная работа включена, агенты не зарегистрированы.</p>
            )
          ) : agents === null ? (
            <p className={styles.inspectMuted}>Статус агентов недоступен.</p>
          ) : (
            <p className={styles.inspectMuted}>Совместная работа с агентами отключена (ENABLE_AGENT_COLLABORATION).</p>
          )}
        </section>
      </div>
    </aside>
  );
}

type AuditEventView = {
  id?: number | string;
  event?: string;
  state_version?: number;
  timestamp?: string | null;
  operation?: unknown;
};

const EVENT_LABEL: Record<string, string> = {
  pending: 'ожидает решения',
  executed: 'выполнено',
  rejected: 'отклонено',
  stale: 'устарело',
};

/**
 * Session history. The backend increments `state_version` by one per commit,
 * so a rollback target is simply any lower version number. Critical actions
 * (delete/export) additionally leave an entry in the audit journal, shown
 * separately so the two concepts are not conflated.
 */
function VersionHistory({
  appId,
  session,
  onRestored,
}: {
  appId: AppId;
  session: MiniAppSession;
  onRestored: () => void;
}) {
  const [events, setEvents] = useState<AuditEventView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyVersion, setBusyVersion] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getSessionAudit(appId, session.session_id);
      const list = Array.isArray(response.events) ? response.events as AuditEventView[] : [];
      setEvents([...list].reverse());
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setLoading(false);
    }
  }, [appId, session.session_id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function restore(version: number) {
    if (busyVersion !== null || version >= session.state_version) return;
    setBusyVersion(version);
    setError(null);
    try {
      await rollbackSession(appId, session.session_id, version, session.state_version);
      onRestored();
      await load();
    } catch (failure) {
      setError(`Не удалось откатить: ${describeError(failure)}`);
    } finally {
      setBusyVersion(null);
    }
  }

  // Diffs are linear, so every integer version between 1 and the current one
  // exists. Show newest first and cap the list to keep the panel compact.
  const current = session.state_version;
  const versions = Array.from({ length: Math.min(current, 15) }, (_, index) => current - index);

  return (
    <>
      <section className={styles.inspectSection}>
        <h3>История версий</h3>
        {error && <p className={styles.inspectError} role="alert">{error}</p>}
        <ul className={styles.versionList}>
          {versions.map((version) => {
            const isCurrent = version === current;
            return (
              <li key={version} className={styles.versionItem}>
                <span className={styles.versionNumber}>v{version}</span>
                <span className={styles.versionMeta}>
                  <strong>{isCurrent ? 'текущая версия' : 'сохранённая версия'}</strong>
                </span>
                {isCurrent ? (
                  <span className={styles.versionCurrent}>сейчас</span>
                ) : (
                  <button
                    type="button"
                    className={styles.versionRestore}
                    disabled={busyVersion !== null}
                    aria-label={`Откатить к версии ${version}`}
                    onClick={() => void restore(version)}
                  >
                    {busyVersion === version ? 'Откат…' : 'Откатить'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {current > 15 && (
          <p className={styles.inspectMuted}>Показаны последние 15 из {current}.</p>
        )}
      </section>

      <section className={styles.inspectSection}>
        <h3>
          Журнал операций
          <button type="button" className={styles.inspectReload} onClick={() => void load()} disabled={loading} aria-label="Обновить журнал операций">
            {loading ? '…' : '↻'}
          </button>
        </h3>
        {events && events.length === 0 && (
          <p className={styles.inspectMuted}>Критических операций ещё не было.</p>
        )}
        {events && events.length > 0 && (
          <ul className={styles.versionList}>
            {events.map((event) => (
              <li key={String(event.id ?? `${event.state_version}-${event.timestamp}`)} className={styles.versionItem}>
                <span className={styles.versionNumber}>v{event.state_version ?? '—'}</span>
                <span className={styles.versionMeta}>
                  <strong>{EVENT_LABEL[event.event ?? ''] ?? event.event ?? 'событие'}</strong>
                  {event.timestamp && (
                    <span>{new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(event.timestamp))}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function App() {
  const [conversations, setConversations] = useState<ConversationView[]>(() => [newConversation()]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [activeApp, setActiveApp] = useState<AppId>(DEFAULT_APP_ID);
  const [authAttempt, setAuthAttempt] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'appearance' | 'models'>('appearance');
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 900,
  );
  const [chatOpen, setChatOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [canvasMode, setCanvasMode] = useState<MiniAppDisplayMode>('primary');
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [command, setCommand] = useState<MiniAppCommand | null>(null);
  const [statusByApp, setStatusByApp] = useState<Partial<Record<AppId, MiniAppStatus>>>({});
  const [assistantMode, setAssistantMode] = useState<'ask' | 'act'>('ask');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentInput[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const { theme, accent, cats, light, setTheme, setAccent } = useAppearance();

  const [user, setUser] = useState<User | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [sending, setSending] = useState(false);
  const [sessionCache, setSessionCache] = useState<
    Record<string, Record<string, MiniAppSession>>
  >({});
  const [loadingSessionKey, setLoadingSessionKey] = useState<string | null>(null);
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [sessionRetry, setSessionRetry] = useState(0);
  const [inspectByApp, setInspectByApp] = useState<Partial<Record<AppId, AppInspectState>>>({});  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [historyActionError, setHistoryActionError] = useState<string | null>(null);
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const [agentsStatus, setAgentsStatus] = useState<AgentsStatus | null>(null);
  const endOfMessages = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const canvasViewport = useRef<HTMLDivElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const commandId = useRef(0);
  const historyLoading = useRef(new Set<string>());
  const sessionLoading = useRef(new Set<string>());
  const failedSessions = useRef(new Set<string>());

  const conversation = conversations.find((item) => item.id === activeId) ?? conversations[0];
  const application = getMiniApp(activeApp) ?? miniAppRegistry[0];
  const sessionRef = resolveSessionRef(conversation, activeApp);
  const activeSession = conversation.remoteId && sessionRef
    ? sessionCache[conversation.remoteId]?.[sessionRef.session_id] ?? null
    : null;
  // A reviewer registered by the active mini-app (planner). It is replaced on
  // every app switch, so a stale handler can never open another app's dialog.
  const reviewRequest = useRef<(() => void) | null>(null);
  const appSessions = conversation.sessions.filter((item) => item.app_id === activeApp);
  const sessionKey = sessionRef ? `${conversation.id}:${sessionRef.session_id}` : null;
  const sessionError = sessionKey ? sessionErrors[sessionKey] : undefined;
  const isSessionLoading = sessionKey !== null && loadingSessionKey === sessionKey;
  const latestRoute = [...conversation.messages].reverse().find((message) => message.route)?.route ?? null;
  const activeInspect = inspectByApp[activeApp];
  const activeStatus = statusByApp[activeApp];
  const viewLabels = application.views;
  const groups = groupConversations(conversations);
  const displayName = user?.display_name || user?.username || 'Local workspace';
  const signedOut = connection === 'unauthenticated';

  // Drops every user-scoped value so a signed-out shell (or a new account on
  // the same tab) never shows the previous account's conversations, sessions
  // or agent output. The backend enforces ownership, but stale UI is still a
  // privacy leak and lets people click actions that can only fail.
  const resetWorkspace = useCallback(() => {
    setConversations([newConversation()]);
    setActiveId(null);
    setDraft('');
    setActiveApp(DEFAULT_APP_ID);
    setCanvasMode('primary');
    setCanvasZoom(1);
    setCommand(null);
    setStatusByApp({});
    setSessionCache({});
    setSessionErrors({});
    setInspectByApp({});
    setHighlightedMessageId(null);
    setPendingAttachments([]);
    setAttachmentError(null);
    setChatOpen(false);
    setHistoryActionError(null);
    setDeletingId(null);
    setMoreOpen(false);
    failedSessions.current.clear();
    historyLoading.current.clear();
    sessionLoading.current.clear();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const currentUser = await me();
        if (cancelled) return;
        setUser(currentUser);
        setConnection('online');
        try {
          const summaries = await listConversations();
          if (cancelled) return;
          if (summaries.length > 0) {
            const remote = summaries.map(conversationFromSummary);
            setConversations(remote);
            setActiveId(remote[0].id);
            const firstSession = lastSessionOf(remote[0]);
            if (firstSession && isAppId(firstSession.app_id)) {
              setActiveApp(firstSession.app_id);
            }
          } else {
            // A new account starts clean even if this tab still holds the
            // previous account's local conversation list.
            resetWorkspace();
          }
        } catch {
          // Keep the local conversation list when the remote history is
          // unavailable; the chat itself still works.
        }
      } catch (error) {
        if (!cancelled) {
          if (error instanceof ApiError && error.status === 401) {
            setUser(null);
            resetWorkspace();
            setConnection('unauthenticated');
          } else {
            setConnection('offline');
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authAttempt, resetWorkspace]);

  // AI collaboration status is a lightweight, non-fatal probe: failures just
  // hide the section rather than blocking the shell.
  useEffect(() => {
    let cancelled = false;
    void getAgentsStatus()
      .then((status) => { if (!cancelled) setAgentsStatus(status); })
      .catch(() => { if (!cancelled) setAgentsStatus(null); });
    return () => {
      cancelled = true;
    };
  }, [authAttempt]);

  // First-run orientation is the conversation itself: open the assistant once
  // per browser once the shell is usable instead of covering it with a modal.
  useEffect(() => {
    if (connection === 'checking' || connection === 'unauthenticated') return;
    try {
      if (window.localStorage.getItem('studio:assistant-intro:v1') !== null) return;
      window.localStorage.setItem('studio:assistant-intro:v1', 'done');
    } catch {
      return;
    }
    setChatOpen(true);
  }, [connection]);

  useEffect(() => {
    setInspectByApp({});
    setHighlightedMessageId(null);
  }, [activeId]);

  useEffect(() => {
    setCanvasMode('primary');
  }, [activeApp]);

  // Settings modal: move focus in on open and return it to the trigger on close.
  useEffect(() => {
    if (!settingsOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    document.querySelector<HTMLElement>('[role="dialog"][aria-label="Персонализация"] [role="tab"]')?.focus();
    return () => {
      previouslyFocused?.focus?.();
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (conversation.messages.length > 0) endOfMessages.current?.scrollIntoView({ block: 'nearest' });
  }, [conversation.id, conversation.messages.length, chatOpen]);

  useEffect(() => {
    const target = conversations.find((item) => item.id === activeId) ?? conversations[0];
    if (!target?.remoteId || target.loaded || target.loading) return;
    if (historyLoading.current.has(target.id)) return;
    void loadHistory(target);
  }, [activeId, conversations]);

  const remoteConversationId = conversation.remoteId;
  useEffect(() => {
    if (!remoteConversationId || !sessionRef || !sessionKey) return;
    if (sessionCache[remoteConversationId]?.[sessionRef.session_id]) return;
    if (sessionLoading.current.has(sessionKey) || failedSessions.current.has(sessionKey)) return;

    let cancelled = false;
    const sessionId = sessionRef.session_id;
    sessionLoading.current.add(sessionKey);
    setLoadingSessionKey(sessionKey);
    void (async () => {
      try {
        const session = await fetchMiniAppSession(activeApp, sessionId, remoteConversationId);
        if (cancelled) return;
        setSessionCache((previous) => ({
          ...previous,
          [remoteConversationId]: {
            ...previous[remoteConversationId],
            [sessionId]: session,
          },
        }));
        setSessionErrors((previous) => {
          if (!(sessionKey in previous)) return previous;
          const next = { ...previous };
          delete next[sessionKey];
          return next;
        });
      } catch (error) {
        if (!cancelled) {
          failedSessions.current.add(sessionKey);
          setSessionErrors((previous) => ({ ...previous, [sessionKey]: describeError(error) }));
        }
      } finally {
        sessionLoading.current.delete(sessionKey);
        if (!cancelled) {
          setLoadingSessionKey((current) => (current === sessionKey ? null : current));
        }
      }
    })();

    return () => {
      // Marking the request cancelled must also release the in-flight key:
      // the effect re-runs whenever the conversation history resolves its
      // remote id, and a leftover key made the second run bail out, leaving
      // the canvas stuck on "Загружаю сессию…" forever.
      cancelled = true;
      sessionLoading.current.delete(sessionKey);
    };
  }, [activeApp, remoteConversationId, sessionKey, sessionRef, sessionCache, sessionRetry]);

  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (moreMenu.current && !moreMenu.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [moreOpen]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (document.querySelector(':popover-open')) return;
        if (moreOpen) {
          setMoreOpen(false);
          moreButton.current?.focus();
        } else if (settingsOpen) setSettingsOpen(false);
        else if (inspectorOpen) setInspectorOpen(false);
        else if (chatOpen) setChatOpen(false);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i') {
        event.preventDefault();
        setInspectorOpen((value) => !value);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, inspectorOpen, chatOpen, moreOpen]);

  async function loadHistory(target: Pick<ConversationView, 'id' | 'remoteId'>) {
    if (!target.remoteId || historyLoading.current.has(target.id)) return;
    const remoteId = target.remoteId;
    historyLoading.current.add(target.id);
    setConversations((items) => items.map((item) =>
      item.id === target.id ? { ...item, loading: true, error: null } : item,
    ));
    try {
      const history = await getConversationHistory(remoteId);
      setConversations((items) => items.map((item) =>
        item.id === target.id ? mergeHistory(item, history) : item,
      ));
      // Do not steal the active app here: history resolves asynchronously and
      // used to switch away from the app the user had just opened from a route
      // message. The conversation's last session is restored on selection.
    } catch (error) {
      if (error instanceof TypeError) setConnection('offline');
      setConversations((items) => items.map((item) =>
        item.id === target.id
          ? { ...item, loading: false, loaded: true, error: describeError(error) }
          : item,
      ));
    } finally {
      historyLoading.current.delete(target.id);
    }
  }

  function createConversation() {
    setSettingsOpen(false);
    setConfirmationError(null);
    const next = newConversation();
    setConversations((items) => [next, ...items]);
    setActiveId(next.id);
    setDraft('');
    setChatOpen(true);
  }

  function selectConversation(id: string) {
    setConfirmationError(null);
    // Restore the app of the conversation's last session. Without this the
    // canvas kept showing whichever app was open before, which looked like the
    // selected conversation failed to open its session.
    const target = conversations.find((item) => item.id === id);
    const lastSession = target ? lastSessionOf(target) : undefined;
    const appId = lastSession && isAppId(lastSession.app_id) ? lastSession.app_id : null;
    const sessionId = lastSession?.session_id;
    if (appId) {
      setActiveApp(appId);
      if (sessionId) {
        setConversations((items) => items.map((item) => item.id === id
          ? {
              ...item,
              selectedSessionByApp: { ...item.selectedSessionByApp, [appId]: sessionId },
            }
          : item));
      }
    }
    setActiveId(id);
    setDraft('');
    setChatOpen(true);
    setSettingsOpen(false);
  }

  /**
   * One assistant turn for both modes.
   *
   * `ask` answers with the whole-conversation context. `act` lets the backend
   * route first and then run the agent of the routed app/session — the composer
   * never decides which mini-app is the target. Safe operations are applied by
   * the server; critical ones stay behind the app's confirmation gate.
   */
  async function sendTurn(event: FormEvent) {
    event.preventDefault();
    const attachments = pendingAttachments;
    const text = draft.trim() || (attachments.length > 0 ? 'Разбери приложенные файлы.' : '');
    if (!text || sending || conversation.loading) return;

    const mode = assistantMode;
    const conversationId = conversation.id;
    const userMessage: ChatMessageView = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      attachments: attachments.length > 0
        ? attachments.map(({ name, size }) => ({ name, size }))
        : undefined,
    };
    const pendingId = crypto.randomUUID();
    const pending: ChatMessageView = mode === 'act'
      ? {
          id: pendingId,
          role: 'studio',
          content: '',
          query: text,
          agent: { state: 'running', instruction: text },
        }
      : {
          id: pendingId,
          role: 'studio',
          content: attachments.length > 0
            ? 'Читаю вложения и подбираю mini-app…'
            : 'Маршрутизирую запрос…',
          query: text,
          route: { status: 'pending', appId: null, candidates: [] },
        };

    setConversations((items) => items.map((item) => item.id === conversationId
      ? {
          ...item,
          title: item.messages.length === 0
            ? (text || attachments[0]?.name || 'Новый диалог').slice(0, 48)
            : item.title,
          messages: [...item.messages, userMessage, pending],
        }
      : item));
    setDraft('');
    setPendingAttachments([]);
    setAttachmentError(null);
    setSending(true);

    try {
      const response = await sendAssistant({
        mode,
        query: text,
        conversation_id: conversation.remoteId ?? undefined,
        attachments: attachments.length > 0
          ? attachments.map(({ name, mime, size, text: content }) => ({ name, mime, size, text: content }))
          : undefined,
        context: {
          app_id: activeApp,
          session_id: activeSession?.session_id ?? null,
          state_version: activeSession?.state_version ?? null,
          view: canvasMode === 'primary' ? viewLabels.primary : viewLabels.alternate,
          // `null` is an explicit "Новая сессия" choice, `undefined` is the
          // default fallback. Only the former must block reopening an old one.
          new_session: conversation.selectedSessionByApp[activeApp] === null,
        },
      });
      const studio = assistantMessageView(response, text, pendingId);
      setConversations((items) => items.map((item) => item.id === conversationId
        ? {
            ...item,
            remoteId: item.remoteId ?? response.conversation_id,
            messages: item.messages.map((message) =>
              message.id === pendingId ? studio : message,
            ),
          }
        : item));

      const appId = isAppId(response.app_id) ? response.app_id : null;
      if (appId) {
        // `new_session` and `no_session` open the launch screen, an action or
        // a navigation reopens the exact session the backend resolved.
        const launch = response.kind === 'new_session' || response.kind === 'no_session';
        openApp(
          appId,
          launch || typeof response.session_id !== 'string' ? null : response.session_id,
        );
        if (response.kind === 'action' && typeof response.session_id === 'string') {
          // The agent changed the state server-side; pull the new version into
          // the cache so the canvas does not wait for a manual refresh.
          try {
            const fresh = await fetchMiniAppSession(
              appId,
              response.session_id,
              response.conversation_id,
            );
            handleSessionChange(fresh);
          } catch {
            // The canvas has its own retry path; the turn itself succeeded.
          }
        }
      }
      setConnection('online');
    } catch (error) {
      const content = mode === 'act'
        ? ''
        : `Не удалось получить ответ: ${describeError(error)}. Проверьте соединение и повторите запрос.`;
      const fallback: ChatMessageView = {
        id: pendingId,
        role: 'studio',
        content,
        agent: mode === 'act'
          ? { state: 'failed', instruction: text, error: describeError(error) }
          : undefined,
      };
      setConversations((items) => items.map((item) => item.id === conversationId
        ? {
            ...item,
            messages: item.messages.map((message) =>
              message.id === pendingId ? fallback : message,
            ),
          }
        : item));
      if (error instanceof TypeError) setConnection('offline');
    } finally {
      setSending(false);
    }
  }

  async function attachFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setAttachmentError(null);
    const accepted: ChatAttachmentInput[] = [];
    for (const file of Array.from(files)) {
      if (file.size > ATTACHMENT_MAX_BYTES) {
        setAttachmentError(`«${file.name}» больше 256 КБ. Приложите файл меньше.`);
        continue;
      }
      try {
        const content = (await file.text()).slice(0, ATTACHMENT_MAX_CHARS);
        accepted.push({
          name: file.name,
          size: file.size,
          mime: file.type || 'text/plain',
          text: content,
        });
      } catch {
        setAttachmentError(`Не удалось прочитать «${file.name}».`);
      }
    }
    if (accepted.length > 0) {
      setPendingAttachments((current) => [...current, ...accepted]);
    }
  }

  function removeAttachment(name: string) {
    setPendingAttachments((current) => current.filter((item) => item.name !== name));
  }

  async function selectManualApp(messageId: string, appId: AppId) {
    const message = conversation.messages.find((item) => item.id === messageId);
    if (!message || sending) return;
    if (!conversation.remoteId || !message.query) {
      setActiveApp(appId);
      return;
    }

    const conversationId = conversation.id;
    const remoteId = conversation.remoteId;
    const query = message.query;
    setSending(true);
    setConversations((items) => items.map((item) => item.id === conversationId
      ? {
          ...item,
          messages: item.messages.map((entry) => entry.id === messageId
            ? {
                ...entry,
                content: 'Уточняю маршрут…',
                candidates: undefined,
                route: { status: 'pending', appId: null, candidates: [] },
              }
            : entry),
        }
      : item));

    try {
      const response = await routeMessage({
        query,
        conversation_id: remoteId,
        manual_app_id: appId,
      });
      const studio = routeMessageView(response, query, messageId);
      setConversations((items) => items.map((item) => item.id === conversationId
        ? {
            ...item,
            messages: item.messages.map((entry) =>
              entry.id === messageId ? studio : entry,
            ),
          }
        : item));
      setActiveApp(appId);
      setConnection('online');
    } catch (error) {
      const restored: ChatMessageView = {
        ...message,
        content: `Не удалось выбрать приложение: ${describeError(error)}.`,
      };
      setConversations((items) => items.map((item) => item.id === conversationId
        ? {
            ...item,
            messages: item.messages.map((entry) =>
              entry.id === messageId ? restored : entry,
            ),
          }
        : item));
      if (error instanceof TypeError) setConnection('offline');
    } finally {
      setSending(false);
    }
  }

  /**
   * Opens an app. A session id reopens that exact session, `null` starts a new
   * one (a route message was picked), and `undefined` keeps the current choice
   * (the app tab was clicked).
   */
  function openApp(appId: AppId, sessionId?: string | null) {
    setActiveApp(appId);
    if (sessionId !== undefined) {
      setConversations((items) => items.map((item) => item.id === conversation.id
        ? {
            ...item,
            selectedSessionByApp: { ...item.selectedSessionByApp, [appId]: sessionId },
          }
        : item));
    }
    setSettingsOpen(false);
  }

  function focusComposer() {
    requestAnimationFrame(() => {
      const field = composerRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }

  /** Fill the composer with a suggested prompt and focus it for editing. */
  function applyQuickStart(start: QuickStart) {
    setActiveApp(start.appId);
    setChatOpen(true);
    setDraft(start.prompt);
    focusComposer();
  }

  /**
   * Open a mini-app straight away instead of routing a message: selects the
   * app and dismisses the assistant so the canvas is visible.
   */
  function launchQuickStart(start: QuickStart) {
    setActiveApp(start.appId);
    setChatOpen(false);
  }

  /** Re-open the assistant from settings or a scenario link. */
  function openAssistant() {
    setSettingsOpen(false);
    setChatOpen(true);
    focusComposer();
  }

  const handleSessionChange = useCallback((session: MiniAppSession) => {
    const conversationId = session.conversation_id;
    const appId = isAppId(session.app_id) ? session.app_id : null;
    if (!conversationId || !appId) return;
    setSessionCache((previous) => ({
      ...previous,
      [conversationId]: {
        ...previous[conversationId],
        [session.session_id]: session,
      },
    }));
    setConversations((items) => items.map((item) =>
      item.remoteId === conversationId || (!item.remoteId && item.id === conversationId)
        ? {
            ...item,
            remoteId: item.remoteId ?? conversationId,
            sessions: upsertSession(item.sessions, session),
            activeSessionId: session.session_id,
            selectedSessionByApp: { ...item.selectedSessionByApp, [appId]: session.session_id },
          }
        : item,
    ));
  }, []);

  /**
   * Подтверждает или отклоняет критическую операцию прямо из карточки агента.
   * Само решение выполняет `handleAgentConfirmations`, чтобы одиночное и
   * массовое подтверждение шли одним путём.
   */
  async function handleAgentConfirmation(
    message: ChatMessageView,
    confirmationId: string,
    decision: ConfirmationDecision,
  ): Promise<void> {
    await handleAgentConfirmations(message, [confirmationId], decision);
  }

  /**
   * Проводит одно или несколько решений через confirmation-эндпоинты mini-app.
   *
   * Операции из одного хода агента подтверждаются последовательно: каждая
   * следующая использует версию состояния, которую вернула предыдущая. При
   * конфликте версий сессия перезагружается, а оставшиеся пункты карточки
   * помечаются устаревшими.
   */
  async function handleAgentConfirmations(
    message: ChatMessageView,
    confirmationIds: string[],
    decision: ConfirmationDecision,
  ): Promise<void> {
    if (confirmationIds.length === 0) return;
    const appId = message.appId;
    const sessionId = message.sessionId;
    const pending = message.agent?.result?.pending_confirmations ?? [];
    const first = pending.find((item) => item.confirmation_id === confirmationIds[0]);
    const expectedVersion =
      first?.expected_version
      ?? message.agent?.result?.state_version
      ?? message.stateVersion;
    if (!appId || !sessionId || expectedVersion === undefined) {
      throw new Error('В сообщении нет данных сессии для подтверждения операции.');
    }
    if (appId !== 'research-board' && appId !== 'project-planner' && appId !== 'data-explorer') {
      throw new Error(`Подтверждение из чата не поддерживается для «${appId}».`);
    }

    const ownerConversationId = conversation.id;
    const remoteConversationId = conversation.remoteId ?? ownerConversationId;
    setConfirmationError(null);

    const settleMessage = (
      confirmationId: string,
      outcome: ConfirmationOutcome,
      stateVersion: number,
    ) => {
      setConversations((items) => items.map((item) => item.id === ownerConversationId
        ? {
            ...item,
            messages: item.messages.map((entry) => {
              if (entry.id !== message.id || !entry.agent?.result) return entry;
              return {
                ...entry,
                stateVersion,
                agent: {
                  ...entry.agent,
                  result: settlePendingConfirmation(
                    entry.agent.result,
                    confirmationId,
                    outcome,
                    stateVersion,
                  ),
                },
              };
            }),
          }
        : item));
    };

    let currentVersion = expectedVersion;
    let latestFresh: MiniAppSession | null = null;
    try {
      for (const confirmationId of confirmationIds) {
        let fresh: MiniAppSession;
        try {
          if (appId === 'research-board') {
            fresh = toMiniAppSession(
              appId,
              await confirmResearchBoard(sessionId, confirmationId, decision, currentVersion),
              remoteConversationId,
            );
          } else if (appId === 'project-planner') {
            fresh = toMiniAppSession(
              appId,
              await confirmProjectPlanner(sessionId, confirmationId, decision, currentVersion),
              remoteConversationId,
            );
          } else {
            fresh = toMiniAppSession(
              appId,
              await confirmDataExplorer(sessionId, confirmationId, decision, currentVersion),
              remoteConversationId,
            );
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            let latest: MiniAppSession | null = null;
            try {
              latest = await fetchMiniAppSession(appId, sessionId, remoteConversationId);
              handleSessionChange(latest);
              openApp(appId, latest.session_id);
            } catch {
              // У холста свой путь повторной попытки; карточка всё равно покажет конфликт.
            }
            const currentOnServer = latest?.state_version ?? currentVersion;
            settleMessage(confirmationId, 'stale', currentOnServer);
            // Сверка истории заменит локальное состояние карточки состоянием из
            // аудита, поэтому подтверждение, решённое в другом месте или
            // устаревшее после смены версии, перестанет предлагать мёртвые кнопки.
            // Уведомление живёт в чате, а не только в перемонтированной карточке,
            // чтобы оставаться видимым.
            await loadHistory({ id: ownerConversationId, remoteId: remoteConversationId });
            setConfirmationError(
              latest && currentOnServer !== currentVersion
                ? `Сессия уже изменилась (актуальная версия ${currentOnServer}). Операция помечена как устаревшая — повторите задачу агенту, если она ещё нужна.`
                : `Подтверждение уже не действует: ${describeError(error)}. Карточка обновлена.`,
            );
            return;
          }
          throw error;
        }
        currentVersion = fresh.state_version;
        handleSessionChange(fresh);
        settleMessage(confirmationId, decision, currentVersion);
        latestFresh = fresh;
      }
      if (latestFresh) {
        openApp(appId, latestFresh.session_id);
        setConnection('online');
      }
    } catch (error) {
      const action = decision === 'approve' ? 'подтвердить' : 'отклонить';
      throw new Error(`Не удалось ${action} операцию: ${describeError(error)}`);
    }
  }

  /** Switch the canvas to another session of the same app in this conversation. */
  function selectSession(appId: AppId, sessionId: string | null) {
    setConversations((items) => items.map((item) =>
      item.id === conversation.id
        ? { ...item, selectedSessionByApp: { ...item.selectedSessionByApp, [appId]: sessionId } }
        : item,
    ));
  }

  const handleInspect = useCallback((value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const event = value as {
      kind?: string;
      appId?: unknown;
      inspection?: Inspection;
      action?: UIAction;
    };
    const appId = event.appId;
    if (!isAppId(appId)) return;
    if (event.kind === 'schema' && event.inspection) {
      const inspection = event.inspection;
      setInspectByApp((previous) => {
        const current = previous[appId] ?? {};
        if (
          current.schema
          && current.schema.valid === inspection.valid
          && JSON.stringify(current.schema.errors) === JSON.stringify(inspection.errors)
        ) {
          return previous;
        }
        return { ...previous, [appId]: { ...current, schema: inspection } };
      });
    } else if (event.kind === 'action' && event.action) {
      const action = event.action;
      setInspectByApp((previous) => ({
        ...previous,
        [appId]: { ...previous[appId], action },
      }));
    }
  }, []);

  const handleReviewRequest = useCallback((handler: (() => void) | null) => {
    reviewRequest.current = handler;
  }, []);

  const handleStatus = useCallback((appId: AppId, status: MiniAppStatus | null) => {
    setStatusByApp((previous) => {
      if (status === null) {
        if (!(appId in previous)) return previous;
        const next = { ...previous };
        delete next[appId];
        return next;
      }
      return { ...previous, [appId]: status };
    });
  }, []);

  async function handleHandoff(result: unknown) {
    setChatOpen(true);
    if (conversation.remoteId) {
      try {
        const history = await getConversationHistory(conversation.remoteId);
        setConversations((items) => items.map((item) =>
          item.id === conversation.id ? mergeHistory(item, history) : item,
        ));
        const handoffMessages = history.messages
          .map(historyMessageToView)
          .filter((message) => message.role === 'studio' && message.handoff != null);
        const lastHandoff = handoffMessages.at(-1);
        if (lastHandoff) setHighlightedMessageId(lastHandoff.id);
        return;
      } catch {
        // Fall through to the local echo when history cannot be reloaded.
      }
    }

    const fallbackId = crypto.randomUUID();
    const fallback: ChatMessageView = {
      id: fallbackId,
      role: 'studio',
      content: 'Итог mini-app сохранён в чат.',
      appId: appIdFromValue(result) ?? activeApp,
      sessionId: sessionIdFromValue(result) ?? undefined,
      handoff: result,
    };
    setConversations((items) => items.map((item) =>
      item.id === conversation.id
        ? { ...item, messages: [...item.messages, fallback] }
        : item,
    ));
    setHighlightedMessageId(fallbackId);
  }

  function retryHistory() {
    setConversations((items) => items.map((item) =>
      item.id === conversation.id
        ? { ...item, loaded: false, loading: false, error: null }
        : item,
    ));
  }

  /**
   * Deletes a conversation remotely (when it exists on the server) and removes
   * it locally. Falls back to the next conversation, or a fresh one.
   */
  async function removeConversation(id: string) {
    const target = conversations.find((item) => item.id === id);
    if (!target || deletingId) return;
    setHistoryActionError(null);
    setDeletingId(id);
    try {
      if (target.remoteId) await deleteConversation(target.remoteId);
      setConversations((items) => {
        const remaining = items.filter((item) => item.id !== id);
        if (remaining.length === 0) {
          const fresh = newConversation();
          setActiveId(fresh.id);
          return [fresh];
        }
        if (activeId === id) setActiveId(remaining[0].id);
        return remaining;
      });
    } catch (error) {
      setHistoryActionError(`Не удалось удалить диалог: ${describeError(error)}`);
    } finally {
      setDeletingId(null);
    }
  }

  async function signOut() {
    try {
      await logout();
    } catch {
      // Clearing local state is still the right outcome if the cookie is gone.
    }
    setUser(null);
    resetWorkspace();
    setConnection('unauthenticated');
    setSettingsOpen(false);
  }

  function retrySession() {
    if (!sessionKey) return;
    failedSessions.current.delete(sessionKey);
    setSessionErrors((previous) => {
      if (!(sessionKey in previous)) return previous;
      const next = { ...previous };
      delete next[sessionKey];
      return next;
    });
    setSessionRetry((value) => value + 1);
  }

  function dispatchCommand(kind: MiniAppCommand['kind']) {
    commandId.current += 1;
    setCommand({ id: commandId.current, kind });
  }

  function toggleMoreMenu() {
    setMoreOpen((value) => {
      const next = !value;
      if (next) {
        requestAnimationFrame(() => {
          moreMenu.current
            ?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')
            ?.focus();
        });
      }
      return next;
    });
  }

  function handleMoreMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      moreMenu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(current + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(current - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  }

  /** Tabbing out of the menu should close it like any other menu button. */
  function handleMoreMenuBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setMoreOpen(false);
    }
  }

  /**
   * Re-fetches the active session (after a rollback or external edit) and
   * pushes it into the cache the canvas reads from.
   */
  async function refreshActiveSession() {
    if (!activeSession || !conversation.remoteId) return;
    try {
      const fresh = await fetchMiniAppSession(
        activeApp,
        activeSession.session_id,
        conversation.remoteId,
      );
      handleSessionChange(fresh);
    } catch (error) {
      setSessionErrors((previous) => ({
        ...previous,
        [sessionKey ?? activeSession.session_id]: describeError(error),
      }));
    }
  }

  function zoomBy(delta: number) {
    setCanvasZoom((value) => Math.min(1.25, Math.max(0.75, Math.round((value + delta) * 100) / 100)));
  }

  function panCanvas(direction: -1 | 1) {
    canvasViewport.current?.scrollBy({ left: direction * 280, behavior: 'smooth' });
  }

  function resetCanvas() {
    setCanvasZoom(1);
    canvasViewport.current?.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  }

  const ApplicationComponent = application.component;
  const conflicts = activeStatus?.conflicts;
  const synthesis = activeStatus?.synthesis;
  const connectionLabel = connection === 'checking'
    ? 'Подключение…'
    : connection === 'online'
      ? 'Online'
      : connection === 'unauthenticated'
        ? 'Требуется вход'
        : 'Offline demo';
  return (
    <div
      className={`${styles.shell} ${light ? styles.light : ''} ${cats ? styles.cats : ''} ${signedOut || !historyOpen ? styles.historyCollapsed : ''}`}
      style={{ '--accent': accent } as CSSProperties}
    >
      <a className={styles.skipLink} href="#workspace-main">К рабочему пространству</a>

      <nav className={styles.rail} aria-label="Рабочая навигация">
        <span className={styles.railBrand} title={cats ? 'Conversational Mini-App Studio · мяу!' : 'Conversational Mini-App Studio'}>
          {cats ? <CatFace size={28} /> : <StudioIcon name="studio" />}
        </span>
        <div className={styles.railGroup}>
          {!signedOut && (
            <button
              type="button"
              className={styles.railButton}
              aria-pressed={historyOpen}
              aria-controls="conversations"
              title={historyOpen ? 'Скрыть список диалогов' : 'Показать список диалогов'}
              aria-label={historyOpen ? 'Скрыть список диалогов' : 'Показать список диалогов'}
              onClick={() => setHistoryOpen((value) => !value)}
            >
              <StudioIcon name={historyOpen ? 'sidebar-collapse' : 'sidebar'} />
            </button>
          )}
        </div>
        <div className={styles.railSpacer} />
        {!signedOut && (
          <button
            type="button"
            className={styles.railButton}
            aria-pressed={settingsOpen}
            title="Персонализация"
            aria-label="Персонализация"
            onClick={() => setSettingsOpen(true)}
          >
            <StudioIcon name="settings" />
          </button>
        )}
      </nav>

      {!signedOut && (
        <aside
          id="conversations"
          className={`${styles.history} ${historyOpen ? styles.historyOpen : ''}`}
          aria-label="Диалоги"
        >
          <header className={styles.historyHeader}>
            <h2>Диалоги{cats && <span className={styles.historyPaw} aria-hidden="true">🐾</span>}</h2>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Новый диалог"
              title="Новый диалог"
              onClick={createConversation}
            >
              <StudioIcon name="plus" />
            </button>
          </header>
          <nav className={styles.conversationGroups} aria-label="Список диалогов">
            {groups.map((group) => (
              <section key={group.key} className={styles.conversationGroup} aria-labelledby={`group-${group.key}`}>
                <h3 id={`group-${group.key}`}>{group.label}</h3>
                {group.items.map((item) => {
                  const lastMessage = item.messages.at(-1);
                  return (
                    <div
                      key={item.id}
                      className={styles.conversationRow}
                      data-current={item.id === conversation.id ? 'true' : undefined}
                    >
                      <button
                        type="button"
                        className={styles.conversationItem}
                        title={item.title}
                        aria-current={item.id === conversation.id ? 'page' : undefined}
                        onClick={() => selectConversation(item.id)}
                      >
                        <span className={styles.conversationAvatar}>{projectInitials(item.title)}</span>
                        <span className={styles.conversationText}>
                          <strong>{item.title}</strong>
                          <span>{lastMessage?.content ?? item.sessions.at(-1)?.app_id ?? 'Пустой диалог'}</span>
                        </span>
                        <span className={styles.conversationTime}>
                          {group.key === 'today' || group.key === 'yesterday'
                            ? formatConversationTime(item.createdAt)
                            : formatConversationDay(item.createdAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={styles.conversationDelete}
                        aria-label={`Удалить диалог «${item.title}»`}
                        title="Удалить диалог"
                        disabled={deletingId === item.id}
                        onClick={() => {
                          if (window.confirm(`Удалить диалог «${item.title}»? Действие необратимо.`)) {
                            void removeConversation(item.id);
                          }
                        }}
                      >
                        <StudioIcon name="close" />
                      </button>
                    </div>
                  );
                })}
              </section>
            ))}
            {groups.length === 0 && <p className={styles.historyEmpty}>Диалогов пока нет.</p>}
            {historyActionError && (
              <p className={styles.historyError} role="alert">{historyActionError}</p>
            )}
          </nav>
          <footer className={styles.historyFooter}>
            <div className={styles.historyUser}>
              <span className={styles.userAvatar}>{projectInitials(displayName)}</span>
              <span className={styles.userMeta}>
                <strong>{displayName}</strong>
                <span>{connectionLabel}</span>
              </span>
              {connection === 'online' || connection === 'offline' ? (
                <button
                  type="button"
                  className={styles.signOut}
                  onClick={() => void signOut()}
                  title="Выйти из аккаунта"
                >
                  Выйти
                </button>
              ) : null}
            </div>
          </footer>
        </aside>
      )}

      <main id="workspace-main" className={styles.main} tabIndex={-1}>
        {connection === 'unauthenticated' ? (
          <AuthPanel onAuthenticated={() => { setConnection('checking'); setAuthAttempt(value => value + 1); }} />
        ) : (
          <>
            <header className={styles.projectHeader}>
              <div className={styles.projectIdentity}>
                {cats && <CatFace size={21} className={styles.headerCat} />}
                <h1 title={conversation.title}>{conversation.title}</h1>
                {((conflicts ?? 0) > 0 || (synthesis ?? 0) > 0) && (
                  <div className={styles.headerStats}>
                    {typeof conflicts === 'number' && conflicts > 0 && (
                      <span className={styles.headerChip} data-tone="danger" title="Конфликты текущего плана или доски">
                        <span className={styles.chipDot} />
                        {conflicts}
                        <span className={styles.chipWord}>{conflicts === 1 ? 'конфликт' : 'конфл.'}</span>
                      </span>
                    )}
                    {typeof synthesis === 'number' && synthesis > 0 && (
                      <span className={styles.headerChip} data-tone="accent" title="Доля подтверждённых утверждений">
                        {Math.round(synthesis)}% <span className={styles.chipWord}>подтверждено</span>
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className={styles.headerActions}>
                <button
                  type="button"
                  className={styles.chatToggle}
                  aria-expanded={chatOpen}
                  aria-controls="studio-chat"
                  onClick={() => setChatOpen((value) => !value)}
                  title="Ассистент: чат, вопросы по mini-app и поручения агенту"
                >
                  <StudioIcon name="sparkle" />
                  <span>Ассистент</span>
                </button>
                <div className={styles.moreWrap} ref={moreMenu} onBlur={handleMoreMenuBlur}>
                  <button
                    ref={moreButton}
                    type="button"
                    className={styles.iconButton}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    aria-controls="studio-more"
                    aria-label="Дополнительные действия"
                    title="Дополнительные действия"
                    onClick={toggleMoreMenu}
                  >
                    <StudioIcon name="more" />
                  </button>
                  {moreOpen && (
                    <div
                      id="studio-more"
                      className={styles.moreMenu}
                      role="menu"
                      aria-label="Дополнительные действия"
                      onKeyDown={handleMoreMenuKeyDown}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false);
                          setInspectorOpen(true);
                        }}
                      >
                        <StudioIcon name="inspect" />
                        <span>Инспектор</span>
                        <kbd>{INSPECT_HINT}</kbd>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!activeSession}
                        title={activeSession ? 'Экспортировать состояние' : 'Сначала создайте сессию mini-app'}
                        onClick={() => {
                          setMoreOpen(false);
                          dispatchCommand('export');
                        }}
                      >
                        <StudioIcon name="export" />
                        <span>Экспорт</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!activeSession}
                        title={activeSession ? 'Сохранить состояние' : 'Сначала создайте сессию mini-app'}
                        onClick={() => {
                          setMoreOpen(false);
                          dispatchCommand('save');
                        }}
                      >
                        <StudioIcon name="save" />
                        <span>Сохранить состояние</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>

            <div className={styles.toolbar}>
              <nav className={styles.appTabs} aria-label="Mini-app">
                {miniAppRegistry.map((item) => (
                  <button
                    key={item.appId}
                    type="button"
                    aria-pressed={item.appId === activeApp}
                    onClick={() => openApp(item.appId)}
                  >
                    <StudioIcon name={appIconName(item.appId)} />
                    {item.name}
                  </button>
                ))}
              </nav>
              <div className={styles.toolbarSpacer} />
              {activeSession && (
                <div
                  className={styles.viewTabs}
                  role="tablist"
                  aria-label="Вид канваса"
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    setCanvasMode(canvasMode === 'primary' ? 'alternate' : 'primary');
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={canvasMode === 'primary'}
                    aria-controls="canvas-panel"
                    tabIndex={canvasMode === 'primary' ? 0 : -1}
                    onClick={() => setCanvasMode('primary')}
                  >
                    <StudioIcon name="timeline" />
                    {viewLabels.primary}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={canvasMode === 'alternate'}
                    aria-controls="canvas-panel"
                    tabIndex={canvasMode === 'alternate' ? 0 : -1}
                    onClick={() => setCanvasMode('alternate')}
                  >
                    <StudioIcon name="graph" />
                    {viewLabels.alternate}
                  </button>
                </div>
              )}
              {(appSessions.length > 1 || (appSessions.length > 0 && !sessionRef)) && (
                <label className={styles.sessionPicker}>
                  <span>Сессия</span>
                  <select
                    value={sessionRef?.session_id ?? ''}
                    onChange={(event) => selectSession(activeApp, event.target.value || null)}
                    aria-label={`Сессия ${application.name}: всего ${appSessions.length}`}
                  >
                    {!sessionRef && <option value="">Новая сессия</option>}
                    {appSessions.map((item, index) => (
                      <option key={item.session_id} value={item.session_id}>
                        {`№${index + 1} · v${item.current_version ?? 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <div className={styles.canvasRow}>
            <div className={styles.canvasViewport}>
              <div className={styles.canvasScroll} ref={canvasViewport}>
                <div
                  id="canvas-panel"
                  role="tabpanel"
                  aria-label="Канвас mini-app"
                  className={styles.canvasContent}
                  style={{ '--canvas-scale': canvasZoom } as CSSProperties}
                >
                  {conversation.loading
                    ? <div className={styles.canvasNotice} role="status">Загружаю диалог…</div>
                    : isSessionLoading
                      ? <div className={styles.canvasNotice} role="status">Загружаю сессию {application.name}…</div>
                      : (
                        <>
                          <Suspense
                            fallback={(
                              <div className={styles.canvasNotice} role="status">
                                Загружаю приложение {application.name}…
                              </div>
                            )}
                          >
                            <ApplicationComponent
                              key={`${conversation.id}:${activeApp}:${sessionRef?.session_id ?? 'new'}`}
                              appId={activeApp}
                              conversationId={conversation.remoteId ?? conversation.id}
                              session={activeSession}
                              displayMode={canvasMode}
                              command={command}
                              onStatus={handleStatus}
                              onReviewRequest={handleReviewRequest}
                              onSessionChange={handleSessionChange}
                              onHandoff={(result) => void handleHandoff(result)}
                              onInspect={handleInspect}
                            />
                          </Suspense>
                          {sessionError && (
                            <div className={styles.canvasNotice} role="alert">
                              Не удалось загрузить сессию: {sessionError}
                              <button type="button" onClick={retrySession}>Повторить</button>
                            </div>
                          )}
                        </>
                      )}
                </div>
              </div>
              {activeSession && (
                <div className={styles.zoomDock} aria-label="Масштаб и навигация">
                  <button type="button" onClick={() => panCanvas(-1)} aria-label="Сдвинуть канвас влево" title="Сдвинуть влево">
                    ‹
                  </button>
                  <button type="button" onClick={() => zoomBy(-0.05)} aria-label="Уменьшить масштаб" title="Уменьшить">
                    <StudioIcon name="zoom-out" />
                  </button>
                  <span>{Math.round(canvasZoom * 100)}%</span>
                  <button type="button" onClick={() => zoomBy(0.05)} aria-label="Увеличить масштаб" title="Увеличить">
                    <StudioIcon name="zoom-in" />
                  </button>
                  <button type="button" onClick={() => panCanvas(1)} aria-label="Сдвинуть канвас вправо" title="Сдвинуть вправо">
                    ›
                  </button>
                  <button type="button" className={styles.zoomReset} onClick={resetCanvas} title="Вернуть масштаб и прокрутку">Сброс</button>
                </div>
              )}
            </div>
            </div>

          </>
        )}
      </main>

      {chatOpen && (
        <>
          <button
            type="button"
            className={styles.drawerScrim}
            aria-label="Закрыть ассистента"
            onClick={() => setChatOpen(false)}
          />
          <section className={styles.chatDrawer} id="studio-chat" aria-label="Ассистент">
            <header className={styles.drawerHeader}>
              <div>
                <span className={styles.eyebrow}>Ассистент</span>
                <h2>{cats && <CatFace size={21} />}Studio</h2>
              </div>
              <div className={styles.drawerHeaderActions}>
                <span className={styles.chatCount}>{conversation.messages.length}</span>
                <button type="button" className={styles.iconButton} onClick={() => setChatOpen(false)} aria-label="Закрыть ассистента">
                  <StudioIcon name="close" />
                </button>
              </div>
            </header>
            <div className={styles.assistantContext} aria-label="Открытая сессия mini-app">
              <span className={styles.contextChip}>{application.name}</span>
              {activeSession ? (
                <>
                  <span className={styles.contextMeta}>
                    {activeSession.session_id.slice(0, 8)} · v{activeSession.state_version}
                  </span>
                  <span className={styles.contextMeta}>
                    {canvasMode === 'primary' ? viewLabels.primary : viewLabels.alternate}
                  </span>
                </>
              ) : (
                <span className={styles.contextMuted}>
                  mini-app не открыт — ассистент опирается на историю диалога
                </span>
              )}
            </div>
            <div className={styles.messages}>
              {conversation.loading && <p className={styles.notice} role="status">Загружаю историю диалога…</p>}
              {conversation.error && (
                <div className={styles.notice} role="alert">
                  Не удалось загрузить историю: {conversation.error}
                  <button type="button" onClick={retryHistory}>Повторить</button>
                </div>
              )}
              {confirmationError && (
                <div className={styles.notice} role="alert">
                  {confirmationError}
                  <button type="button" onClick={() => setConfirmationError(null)}>Понятно</button>
                </div>
              )}
              {conversation.messages.length === 0 && !conversation.loading && (
                <div className={styles.welcome}>
                  {cats && <CatMascot size={132} className={styles.welcomeCat} />}
                  <h3>Опишите задачу</h3>
                  <p>
                    Studio подберёт mini-app и соберёт интерфейс. Приложите файл
                    (CSV, JSON, MD, TXT) или откройте готовый сценарий кнопкой «Открыть».
                  </p>
                  <ul className={styles.actionCards} aria-label="Быстрые сценарии">
                    {QUICK_STARTS.map((start) => (
                      <li key={start.appId} className={styles.actionCard}>
                        <button
                          type="button"
                          className={styles.actionCardMain}
                          onClick={() => applyQuickStart(start)}
                          title="Подставить запрос в поле ввода"
                        >
                          <span className={styles.suggestionIcon}><StudioIcon name={appIconName(start.appId)} /></span>
                          <span className={styles.actionCardBody}>
                            <strong>{start.title}</strong>
                            <span className={styles.actionCardBlurb}>{start.blurb}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className={styles.actionOpen}
                          aria-label={`Открыть ${start.title} сразу`}
                          title="Открыть mini-app сразу"
                          onClick={() => launchQuickStart(start)}
                        >
                          <span>Открыть</span>
                          <StudioIcon name="arrow-up-right" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div role="log" aria-label="Сообщения" aria-live="polite" aria-relevant="additions">
                {conversation.messages.map((message) => {
                  const app = getMiniApp(message.appId);
                  return (
                    <article
                      key={message.id}
                      className={`${styles.message} ${message.role === 'user' ? styles.userMessage : ''} ${message.id === highlightedMessageId ? styles.selectedMessage : ''}`}
                    >
                      <strong>{message.role === 'user' ? 'Вы' : 'Studio'}</strong>
                      {message.content && !message.agent && <p>{message.content}</p>}
                      {message.attachments && message.attachments.length > 0 && (
                        <ul className={styles.messageAttachments} aria-label="Вложения">
                          {message.attachments.map((file) => (
                            <li key={file.name}>
                              <StudioIcon name="paperclip" />
                              <span>{file.name}</span>
                              <em>{formatBytes(file.size)}</em>
                            </li>
                          ))}
                        </ul>
                      )}
                      {message.agent && (
                        <AgentRunCard
                          run={message.agent}
                          onReview={reviewRequest.current}
                          onDecide={(confirmationId, decision) => (
                            handleAgentConfirmation(message, confirmationId, decision)
                          )}
                          onDecideAll={(decision) => {
                            const ids = (message.agent?.result?.pending_confirmations ?? [])
                              .map((item) => item.confirmation_id)
                              .filter((id): id is string => typeof id === 'string' && id.length > 0);
                            return handleAgentConfirmations(message, ids, decision);
                          }}
                        />
                      )}
                      {app && (
                        <div className={styles.launchCard}>
                          <div>
                            <span>Приложение</span>
                            <strong>
                              {app.name}
                              {message.stateVersion != null ? ` · v${message.stateVersion}` : ''}
                            </strong>
                          </div>
                          <button
                            type="button"
                            className={styles.launchButton}
                            onClick={() => openApp(app.appId, message.sessionId ?? null)}
                          >
                            {message.kind === 'no_session' ? 'Создать сессию' : 'Открыть'}
                          </button>
                        </div>
                      )}
                      {message.candidates && message.candidates.length > 0 && (
                        <div className={styles.candidates}>
                          {message.candidates.map((candidate) => {
                            const candidateApp = getMiniApp(candidate);
                            return (
                              <button
                                key={candidate}
                                type="button"
                                disabled={sending}
                                onClick={() => void selectManualApp(message.id, candidate)}
                              >
                                {candidateApp?.name ?? candidate}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {message.handoff != null && (
                        <details className={styles.handoffDetails}>
                          <summary>Итог mini-app</summary>
                          <pre>{JSON.stringify(message.handoff, null, 2)}</pre>
                        </details>
                      )}
                    </article>
                  );
                })}
              </div>
            <div ref={endOfMessages} />
            </div>
            <div className={styles.modeSwitch} role="group" aria-label="Режим ассистента">
              <button
                type="button"
                aria-pressed={assistantMode === 'ask'}
                onClick={() => setAssistantMode('ask')}
                title="Ответить и помочь, не меняя mini-app"
              >
                Спросить
              </button>
              <button
                type="button"
                aria-pressed={assistantMode === 'act'}
                onClick={() => setAssistantMode('act')}
                title="Поручить Studio выполнить действие в подходящем mini-app"
              >
                Изменить
              </button>
              <span className={styles.modeHint}>
                {assistantMode === 'act'
                  ? activeSession
                    ? 'Studio выберет mini-app по запросу и применит безопасные правки; критические попросит подтвердить.'
                    : 'Studio выберет mini-app по запросу. Если сессии ещё нет, покажу карточку запуска.'
                  : 'Ответ без изменений в mini-app.'}
              </span>
            </div>
            <form className={styles.composer} onSubmit={sendTurn}>
              <label className={styles.composerLabel} htmlFor="message">
                {assistantMode === 'act'
                  ? 'Задача агенту · mini-app выберет маршрут'
                  : 'Сообщение для Studio'}
              </label>
              {pendingAttachments.length > 0 && (
                <ul className={styles.pendingAttachments} aria-label="Приложенные файлы">
                  {pendingAttachments.map((file) => (
                    <li key={`${file.name}-${file.size}`}>
                      <StudioIcon name="paperclip" />
                      <span>{file.name}</span>
                      <em>{formatBytes(file.size)}</em>
                      <button
                        type="button"
                        aria-label={`Убрать ${file.name}`}
                        onClick={() => removeAttachment(file.name)}
                      >
                        <StudioIcon name="close" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {attachmentError && <p className={styles.attachError} role="alert">{attachmentError}</p>}
              <div>
                <label className={styles.attachButton} title="Приложить файл: CSV, JSON, MD или TXT">
                  <StudioIcon name="paperclip" />
                  <span className={styles.srOnly}>Приложить файл</span>
                  <input
                    type="file"
                    multiple
                    accept={ATTACHMENT_ACCEPT}
                    disabled={sending || conversation.loading}
                    onChange={(event) => void attachFiles(event.target.files)}
                  />
                </label>
                <textarea
                  ref={composerRef}
                  id="message"
                  value={draft}
                  name="message"
                  maxLength={4000}
                  rows={2}
                  disabled={sending || conversation.loading}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={assistantMode === 'act'
                    ? 'Например, добавь подготовку к теории вероятностей на 5 дней…'
                    : 'Например, сравни продажи за два месяца или разбери приложенный CSV…'}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <button
                  type="submit"
                  disabled={(!draft.trim() && pendingAttachments.length === 0) || sending || conversation.loading}
                  aria-label={assistantMode === 'act' ? 'Поручить агенту' : 'Отправить сообщение'}
                >
                  <StudioIcon name={assistantMode === 'act' ? 'sparkle' : 'send'} />
                </button>
              </div>
              <small>
                {assistantMode === 'act'
                  ? 'Enter — поручить, Shift + Enter — новая строка'
                  : 'Enter — отправить, Shift + Enter — новая строка'}
              </small>
            </form>
          </section>
        </>
      )}

      <InspectorDrawer
        open={inspectorOpen}
        route={latestRoute}
        inspect={activeInspect}
        session={activeSession}
        appId={activeApp}
        appName={application.name}
        status={activeStatus}
        connection={connection}
        agents={agentsStatus}
        onRestored={refreshActiveSession}
        onClose={() => setInspectorOpen(false)}
      />

      {settingsOpen && (
        <div
          className={styles.modalScrim}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false);
          }}
        >
          <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Персонализация">
            <button type="button" className={styles.modalClose} onClick={() => setSettingsOpen(false)} aria-label="Закрыть настройки">
              <StudioIcon name="close" />
            </button>
            {(() => {
              const tabs = [
                { id: 'appearance', label: 'Интерфейс' },
                { id: 'models', label: 'Модели ИИ' },
              ] as const;
              const selectTab = (next: (typeof tabs)[number]['id']) => {
                setSettingsTab(next);
                requestAnimationFrame(() => {
                  document.getElementById(`settings-tab-${next}`)?.focus();
                });
              };
              return (
                <>
                  <div
                    className={styles.modalTabs}
                    role="tablist"
                    aria-label="Настройки"
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                      event.preventDefault();
                      const index = tabs.findIndex((item) => item.id === settingsTab);
                      const delta = event.key === 'ArrowRight' ? 1 : -1;
                      selectTab(tabs[(index + delta + tabs.length) % tabs.length].id);
                    }}
                  >
                    {tabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`settings-tab-${tab.id}`}
                        aria-controls="settings-panel"
                        aria-selected={settingsTab === tab.id}
                        tabIndex={settingsTab === tab.id ? 0 : -1}
                        onClick={() => setSettingsTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <div
                    role="tabpanel"
                    id="settings-panel"
                    aria-labelledby={`settings-tab-${settingsTab}`}
                  >
                    {settingsTab === 'appearance' && (
                      <AppearancePanel
                        theme={theme}
                        accent={accent}
                        setTheme={setTheme}
                        setAccent={setAccent}
                        onReplayTour={() => {
                          setSettingsOpen(false);
                          openAssistant();
                        }}
                        onClose={() => setSettingsOpen(false)}
                      />
                    )}
                    {settingsTab === 'models' && <ModelsPanel />}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
