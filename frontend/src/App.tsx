import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import styles from './App.module.css';
import { JsonTree } from './JsonTree';
import { StudioIcon } from './StudioIcon';
import { AuthPanel } from './auth/AuthPanel';
import { OnboardingTour, shouldShowOnboarding } from './onboarding/OnboardingTour';
import { AppearancePanel } from './settings/AppearancePanel';
import { CapabilitiesPanel } from './settings/CapabilitiesPanel';
import { useAppearance } from './settings/useAppearance';
import {
  getConversationHistory,
  me,
  ApiError,
  deleteConversation,
  getAgentsStatus,
  getSessionAudit,
  listConversations,
  logout,
  rollbackSession,
  routeMessage,
  type AgentsStatus,
} from './api';
import type {
  AppId,
  ChatMessage,
  ConversationHistory,
  ConversationHistoryInspect,
  ConversationSessionSummary,
  ConversationSummary,
  RouteResponse,
  User,
} from './api/types';
import { AiCompanion } from './apps/AiCompanion';
import { getMiniApp, isAppId, miniAppRegistry } from './apps/registry';import { fetchMiniAppSession } from './apps/sessions';
import {
  describeError,
  type MiniAppCommand,
  type MiniAppDisplayMode,
  type MiniAppSession,
  type MiniAppStatus,
} from './apps/types';
import type { Inspection } from './renderer/schema';
import type { UIAction } from './renderer/SchemaRenderer';

type ConnectionState = 'checking' | 'online' | 'offline' | 'unauthenticated';
type HistoryMode = 'remote' | 'local';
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
  candidates?: AppId[];
  /** Query that produced this route message; used for manual re-routing. */
  query?: string;
  route?: RouteInfo;
  handoff?: unknown;
}

interface ConversationView {
  id: string;
  remoteId: string | null;
  title: string;
  createdAt: string;
  messages: ChatMessageView[];
  sessions: ConversationSessionSummary[];
  activeSessionId: string | null;
  /** Per-app selected session; several sessions of one app may coexist. */
  selectedSessionByApp: Partial<Record<AppId, string>>;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface AppInspectState {
  schema?: Inspection;
  action?: UIAction;
}

const CONVERSATION_GROUPS: Record<ConversationGroupKey, string> = {
  today: 'TODAY',
  yesterday: 'YESTERDAY',
  week: 'PREVIOUS 7 DAYS',
  earlier: 'EARLIER',
};

const VIEW_LABELS: Record<AppId, { primary: string; alternate: string }> = {
  'project-planner': { primary: 'Timeline', alternate: 'Graph' },
  'research-board': { primary: 'Board', alternate: 'Graph' },
  'data-explorer': { primary: 'Data grid', alternate: 'Chart' },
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

const QUICK_STARTS: QuickStart[] = [
  {
    appId: 'data-explorer',
    title: 'Разобрать данные',
    prompt: 'Покажи продажи и помоги сравнить сценарии',
    blurb: 'CSV/JSON · фильтры, группировка, what-if',
  },
  {
    appId: 'project-planner',
    title: 'Спланировать проект',
    prompt: 'Помоги составить план проекта и проверить зависимости',
    blurb: 'Задачи, сроки, зависимости и дедлайны',
  },
  {
    appId: 'research-board',
    title: 'Проверить исследование',
    prompt: 'Помоги проверить утверждения и собрать источники',
    blurb: 'Утверждения, источники и противоречия',
  },
];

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
    candidates: [],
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
    content = `Маршрут определён: ${app.name}.`;
  } else if (response.status === 'manual_selection') {
    content = 'Не удалось уверенно выбрать приложение. Уточните вариант вручную:';
  }
  return {
    id,
    role: 'studio',
    content,
    appId: response.status === 'matched' ? route.appId ?? undefined : undefined,
    candidates: response.status === 'manual_selection' ? route.candidates : undefined,
    query,
    route,
  };
}

function historyMessageToView(message: ChatMessage, index: number): ChatMessageView {
  const role: ChatRole = message.role === 'user' ? 'user' : 'studio';
  const route = message.inspect ? routeFromHistory(message.inspect) : undefined;
  const handoffApp = appIdFromValue(message.handoff_payload);
  const appId = handoffApp ?? route?.appId ?? undefined;
  return {
    id: `history-${String(message.id ?? index)}`,
    role,
    content: message.content || (message.handoff_payload != null ? 'Итог mini-app сохранён в чат.' : ''),
    appId,
    route,
    handoff: message.handoff_payload ?? undefined,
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
 * wins; otherwise fall back to the newest session of that app, which is what a
 * repeat launch produces.
 */
function resolveSessionRef(
  conversation: ConversationView,
  appId: AppId,
): ConversationSessionSummary | undefined {
  const selected = conversation.selectedSessionByApp[appId];
  const candidates = conversation.sessions.filter((item) => item.app_id === appId);
  return candidates.find((item) => item.session_id === selected) ?? candidates.at(-1);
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

function RouteMeta({ route }: { route: RouteInfo }) {
  const app = getMiniApp(route.appId);
  return (
    <div className={styles.routeMeta} aria-label="Статус маршрута">
      <span className={styles.routeStatus}>{routeStatusLabel(route.status)}</span>
      {app && <span>{app.name}</span>}
      {typeof route.confidence === 'number' && (
        <span>{Math.round(route.confidence * 100)}%</span>
      )}
      {typeof route.latencyMs === 'number' && <span>{route.latencyMs} мс</span>}
      {route.traceId != null && <span>trace #{route.traceId}</span>}
    </div>
  );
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
    <aside className={styles.inspector} aria-label="Inspector">
      <header className={styles.drawerHeader}>
        <div>
          <span className={styles.eyebrow}>Developer</span>
          <h2>Inspector</h2>
        </div>
        <div className={styles.drawerHeaderActions}>
          <kbd>{INSPECT_HINT}</kbd>
          <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Закрыть Inspector">
            <StudioIcon name="close" />
          </button>
        </div>
      </header>
      <div className={styles.inspectorBody}>
        <section className={styles.inspectSection}>
          <h3>Route</h3>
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
          <h3>Session</h3>
          <dl className={styles.inspectGrid}>
            <div><dt>Session ID</dt><dd className={styles.mono}>{session?.session_id ?? '—'}</dd></div>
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
          <h3>Validation</h3>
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
          <h3>AST / JSON</h3>
          {schema ? <JsonTree value={schema} name="inspection" /> : <p className={styles.inspectMuted}>Нет данных схемы.</p>}
        </section>

        <section className={styles.inspectSection}>
          <h3>Last action</h3>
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
  const [activeApp, setActiveApp] = useState<AppId>('data-explorer');
  const [authAttempt, setAuthAttempt] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'appearance' | 'capabilities'>('appearance');
  const [historyOpen, setHistoryOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 900,
  );
  const [chatOpen, setChatOpen] = useState(false);
  // The AI companion is docked next to the canvas and stays open across apps.
  const [companionOpen, setCompanionOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 1280,
  );
  const [focusMode, setFocusMode] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [canvasMode, setCanvasMode] = useState<MiniAppDisplayMode>('primary');
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [command, setCommand] = useState<MiniAppCommand | null>(null);
  const [statusByApp, setStatusByApp] = useState<Partial<Record<AppId, MiniAppStatus>>>({});
  const { theme, accent, light, setTheme, setAccent } = useAppearance();

  const [user, setUser] = useState<User | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [historyMode, setHistoryMode] = useState<HistoryMode>('local');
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
  const [agentsStatus, setAgentsStatus] = useState<AgentsStatus | null>(null);
  const [tourOpen, setTourOpen] = useState(false);
  const endOfMessages = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const canvasViewport = useRef<HTMLDivElement>(null);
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
  const companionSession = activeSession
    ? { session_id: activeSession.session_id, state_version: activeSession.state_version }
    : null;
  const companionKey = activeSession ? `${activeApp}:${activeSession.session_id}` : '';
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
  const viewLabels = VIEW_LABELS[activeApp];
  const groups = groupConversations(conversations);
  const avatar = projectInitials(conversation.title);
  const displayName = user?.display_name || user?.username || 'Local workspace';
  const sessionVersion = activeSession?.state_version;
  const sessionId = activeSession?.session_id;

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
          setHistoryMode('remote');
          if (summaries.length > 0) {
            const remote = summaries.map(conversationFromSummary);
            setConversations(remote);
            setActiveId(remote[0].id);
          }
        } catch {
          if (!cancelled) setHistoryMode('local');
        }
      } catch (error) {
        if (!cancelled) {
          setConnection(error instanceof ApiError && error.status === 401 ? 'unauthenticated' : 'offline');
          setHistoryMode('local');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authAttempt]);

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

  // First-run tour: only once the shell is usable (never over the auth screen).
  useEffect(() => {
    if (connection === 'checking' || connection === 'unauthenticated') return;
    if (!shouldShowOnboarding()) return;
    setTourOpen(true);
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
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (document.querySelector(':popover-open')) return;
        if (tourOpen) setTourOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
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
  }, [settingsOpen, inspectorOpen, chatOpen, tourOpen]);

  async function loadHistory(target: ConversationView) {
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
      const lastSession = history.sessions?.at(-1);
      if (lastSession && isAppId(lastSession.app_id)) setActiveApp(lastSession.app_id);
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
    const next = newConversation();
    setConversations((items) => [next, ...items]);
    setActiveId(next.id);
    setDraft('');
    setChatOpen(true);
  }

  function selectConversation(id: string) {
    setActiveId(id);
    setDraft('');
    setChatOpen(true);
    setSettingsOpen(false);
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending || conversation.loading) return;

    const userMessage: ChatMessageView = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    };
    const pendingId = crypto.randomUUID();
    const pending: ChatMessageView = {
      id: pendingId,
      role: 'studio',
      content: 'Маршрутизирую запрос…',
      query: text,
      route: { status: 'pending', appId: null, candidates: [] },
    };
    const conversationId = conversation.id;

    setConversations((items) => items.map((item) => item.id === conversationId
      ? {
          ...item,
          title: item.messages.length === 0 ? text.slice(0, 48) : item.title,
          messages: [...item.messages, userMessage, pending],
        }
      : item));
    setDraft('');
    setSending(true);

    try {
      const response = await routeMessage({
        query: text,
        conversation_id: conversation.remoteId ?? undefined,
      });
      const studio = routeMessageView(response, text, pendingId);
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
      if (appId) setActiveApp(appId);
      setConnection('online');
    } catch (error) {
      const fallback: ChatMessageView = {
        id: pendingId,
        role: 'studio',
        content: `Не удалось получить маршрут: ${describeError(error)}. Продолжаю локальную демонстрацию — откройте ${getMiniApp(activeApp)?.name ?? activeApp}.`,
        appId: activeApp,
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

  function openApp(appId: AppId) {
    setActiveApp(appId);
    setSettingsOpen(false);
  }

  /** Fill the composer with a suggested prompt and focus it for editing. */
  function applyQuickStart(start: QuickStart) {
    setActiveApp(start.appId);
    setDraft(start.prompt);
    requestAnimationFrame(() => {
      const field = composerRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }

  /**
   * Open a mini-app straight away instead of routing a message: selects the
   * app and dismisses the chat drawer so the canvas is visible.
   */
  function launchQuickStart(start: QuickStart) {
    setActiveApp(start.appId);
    setChatOpen(false);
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

  /** Switch the canvas to another session of the same app in this conversation. */
  function selectSession(appId: AppId, sessionId: string) {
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
    setConnection('unauthenticated');
    setHistoryMode('local');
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
      className={`${styles.shell} ${light ? styles.light : ''} ${historyOpen ? '' : styles.historyCollapsed}`}
      data-focus={focusMode ? 'true' : undefined}
      style={{ '--accent': accent } as CSSProperties}
    >
      <a className={styles.skipLink} href="#workspace-main">К рабочему пространству</a>

      <nav className={styles.rail} aria-label="Рабочая навигация">
        <span className={styles.railBrand} title="Conversational Mini-App Studio">
          <StudioIcon name="studio" />
        </span>
        <div className={styles.railGroup}>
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
        </div>
        <div className={styles.railSpacer} />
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
        <div className={styles.railIdentity} title={`${displayName} · Vault`}>
          <span className={styles.railAvatar}>{avatar}</span>
          <span className={styles.railVault}>v{sessionVersion ?? '1.0'}</span>
        </div>
      </nav>

      <aside
        id="conversations"
        className={`${styles.history} ${historyOpen ? styles.historyOpen : ''}`}
        aria-label="Диалоги"
      >
        <header className={styles.historyHeader}>
          <div>
            <span className={styles.eyebrow}>Workspace</span>
            <h2>Диалоги</h2>
          </div>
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
        <div className={styles.historyLegend}>
          <span>{conversations.length} threads</span>
          <span className={styles.historyMode}>{historyMode === 'remote' ? 'synced' : 'local'}</span>
        </div>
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
          <p>{historyMode === 'remote' ? 'История синхронизирована с сервером.' : 'Локальный режим: история доступна до закрытия вкладки.'}</p>
        </footer>
      </aside>

      <main id="workspace-main" className={styles.main} tabIndex={-1}>
        {connection === 'unauthenticated' ? (
          <AuthPanel onAuthenticated={() => { setConnection('checking'); setAuthAttempt(value => value + 1); }} />
        ) : (
          <>
            <header className={styles.projectHeader}>
              <div className={styles.projectIdentity}>
                <span className={styles.projectAvatar}>{avatar}</span>
                <div className={styles.projectTitles}>
                  <div className={styles.projectTitleRow}>
                    <h1>{conversation.title}</h1>
                    <span className={styles.projectTag}>{application.name}</span>
                  </div>
                  <div className={styles.projectMeta}>
                    <span className={styles.statusDot} data-state={connection} />
                    <span>{connectionLabel}</span>
                    <span className={styles.metaDivider} />
                    <span className={styles.mono} title={sessionId ?? undefined}>
                      {sessionVersion ? `v${sessionVersion}` : 'draft'}
                    </span>
                  </div>
                </div>
              </div>
              <div className={styles.headerActions}>
                {typeof conflicts === 'number' && (
                  <span className={styles.headerChip} data-tone={conflicts > 0 ? 'danger' : 'success'} title="Конфликты текущего плана/доски">
                    <span className={styles.chipDot} />
                    {conflicts}
                    <span className={styles.chipWord}>{conflicts === 1 ? 'конфликт' : 'конфл.'}</span>
                  </span>
                )}
                {typeof synthesis === 'number' && (
                  <span className={styles.headerChip} data-tone="accent" title="Доля подтверждённых утверждений">
                    <span className={styles.chipWord}>синтез</span> {Math.round(synthesis)}%
                  </span>
                )}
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
                <button
                  type="button"
                  className={styles.chatToggle}
                  aria-expanded={companionOpen}
                  aria-controls="ai-companion"
                  onClick={() => setCompanionOpen((value) => !value)}
                  title="ИИ-компаньон: поручить задачу агенту в этой сессии"
                >
                  <StudioIcon name="sparkle" />
                  Компаньон
                </button>
                <button
                  type="button"
                  className={styles.chatToggle}
                  aria-expanded={chatOpen}
                  onClick={() => setChatOpen((value) => !value)}
                >
                  <StudioIcon name="chat" />
                  Диалог
                  <span className={styles.chatCount}>{conversation.messages.length}</span>
                </button>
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
                    <StudioIcon name={item.appId} />
                    {item.name}
                  </button>
                ))}
              </nav>
              {appSessions.length > 1 && sessionRef && (
                <label className={styles.sessionPicker}>
                  <span>Сессия</span>
                  <select
                    value={sessionRef.session_id}
                    onChange={(event) => selectSession(activeApp, event.target.value)}
                    aria-label={`Сессия ${application.name}: всего ${appSessions.length}`}
                  >
                    {appSessions.map((item, index) => (
                      <option key={item.session_id} value={item.session_id}>
                        {`№${index + 1} · v${item.current_version ?? 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className={styles.toolbarActions}>
                <button type="button" onClick={() => setInspectorOpen(true)}>
                  <StudioIcon name="inspect" />
                  Inspect <kbd>{INSPECT_HINT}</kbd>
                </button>
                <button
                  type="button"
                  onClick={() => dispatchCommand('export')}
                  disabled={!activeSession}
                  title={activeSession ? 'Экспортировать состояние' : 'Сначала создайте сессию mini-app'}
                >
                  <StudioIcon name="export" />
                  Export
                </button>
                <button
                  type="button"
                  onClick={() => dispatchCommand('save')}
                  disabled={!activeSession}
                  title={activeSession ? 'Сохранить состояние' : 'Сначала создайте сессию mini-app'}
                >
                  <StudioIcon name="save" />
                  Save State
                </button>
              </div>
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
                          <ApplicationComponent
                            key={`${conversation.id}:${activeApp}`}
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
                <button type="button" className={styles.zoomReset} onClick={resetCanvas}>Fit</button>
              </div>
            </div>
            <AiCompanion
              key={companionKey}
              open={companionOpen}
              compact={false}
              onClose={() => setCompanionOpen(false)}
              appId={activeApp}
              appName={application.name}
              viewName={canvasMode === 'primary' ? viewLabels.primary : viewLabels.alternate}
              conversationTitle={conversation.title}
              session={companionSession}
              status={activeStatus ?? null}
              onOpenChat={() => setChatOpen(true)}
              onReview={reviewRequest.current}
            />
            </div>

            <footer className={styles.statusBar}>
              <span className={styles.statusItem}>
                <span className={styles.statusDot} data-state={connection} />
                {connectionLabel}
              </span>
              <span className={styles.statusItem}>{application.name}</span>
              <span className={styles.statusItem}>{sessionVersion ? `v${sessionVersion}` : 'draft'}</span>
              <span className={styles.statusSpacer} />
              {activeStatus?.metrics.slice(0, 5).map((metric) => (
                <span key={metric.label} className={styles.statusMetric} data-tone={metric.tone ?? 'default'}>
                  <span>{metric.label}</span>
                  <strong>{metric.value}</strong>
                </span>
              ))}
              <span className={styles.statusItem} data-tone={activeInspect?.schema && !activeInspect.schema.valid ? 'danger' : 'default'}>
                {activeInspect?.schema
                  ? activeInspect.schema.valid
                    ? 'schema valid'
                    : `${activeInspect.schema.errors.length} schema errors`
                  : 'schema pending'}
              </span>
              <span className={styles.statusItem}>{INSPECT_HINT} Inspect · Esc close</span>
              <button
                type="button"
                className={styles.statusButton}
                aria-pressed={focusMode}
                onClick={() => {
                  if (!focusMode) setCompanionOpen(false);
                  setFocusMode((value) => !value);
                }}
                title="Свернуть панели: канвас занимает весь экран"
              >
                {focusMode ? 'Выйти из фокуса' : 'Фокус'}
              </button>
              <button
                type="button"
                className={styles.statusButton}
                onClick={() => {
                  setSettingsTab('capabilities');
                  setSettingsOpen(true);
                }}
                title="Что подключено и что ещё не реализовано"
              >
                Возможности · есть пробелы
              </button>
            </footer>
          </>
        )}
        <p className={styles.disclaimer}>
          Самостоятельная платформа. Обязательная или официальная интеграция с ChatGPT/OpenAI отсутствует.
        </p>
      </main>

      {chatOpen && (
        <>
          <button
            type="button"
            className={styles.drawerScrim}
            aria-label="Закрыть чат"
            onClick={() => setChatOpen(false)}
          />
          <section className={styles.chatDrawer} aria-label="Чат">
            <header className={styles.drawerHeader}>
              <div>
                <span className={styles.eyebrow}>Assistant</span>
                <h2>Диалог со Studio</h2>
              </div>
              <div className={styles.drawerHeaderActions}>
                <span className={styles.chatCount}>{conversation.messages.length}</span>
                <button type="button" className={styles.iconButton} onClick={() => setChatOpen(false)} aria-label="Закрыть чат">
                  <StudioIcon name="close" />
                </button>
              </div>
            </header>
            <div className={styles.messages}>
              {conversation.loading && <p className={styles.notice} role="status">Загружаю историю диалога…</p>}
              {conversation.error && (
                <div className={styles.notice} role="alert">
                  Не удалось загрузить историю: {conversation.error}
                  <button type="button" onClick={retryHistory}>Повторить</button>
                </div>
              )}
              {conversation.messages.length === 0 && !conversation.loading && (
                <div className={styles.welcome}>
                  <span className={styles.eyebrow}>Новый диалог</span>
                  <h3>Что нужно сделать?</h3>
                  <p>Напишите запрос или выберите сценарий ниже. Маршрутизатор выберет mini-app автоматически.</p>
                  <ul className={styles.actionCards} aria-label="Быстрые сценарии">
                    {QUICK_STARTS.map((start) => (
                      <li key={start.appId} className={styles.actionCard}>
                        <span className={styles.suggestionIcon}><StudioIcon name={start.appId} /></span>
                        <span className={styles.actionCardBody}>
                          <strong>{start.title}</strong>
                          <span className={styles.actionCardBlurb}>{start.blurb}</span>
                        </span>
                        <span className={styles.actionCardButtons}>
                          <button
                            type="button"
                            className={styles.actionPrimary}
                            onClick={() => applyQuickStart(start)}
                          >
                            Заполнить запрос
                          </button>
                          <button
                            type="button"
                            className={styles.actionSecondary}
                            onClick={() => launchQuickStart(start)}
                          >
                            Открыть ↗
                          </button>
                        </span>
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
                      <p>{message.content}</p>
                      {message.route && <RouteMeta route={message.route} />}
                      {app && (
                        <div className={styles.launchCard}>
                          <div><span>Приложение</span><strong>{app.name}</strong></div>
                          <button type="button" className={styles.launchButton} onClick={() => openApp(app.appId)}>
                            Открыть mini-app ↗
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
            <form className={styles.composer} onSubmit={sendMessage}>
              <label className={styles.composerLabel} htmlFor="message">Сообщение для Studio</label>
              <div>
                <textarea
                  ref={composerRef}
                  id="message"
                  value={draft}
                  name="message"
                  maxLength={4000}
                  rows={2}
                  disabled={sending || conversation.loading}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="Например, сравни продажи за два месяца…"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <button type="submit" disabled={!draft.trim() || sending || conversation.loading} aria-label="Отправить сообщение">
                  <StudioIcon name="send" />
                </button>
              </div>
              <small>Enter — отправить, Shift + Enter — новая строка</small>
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

      <OnboardingTour
        open={tourOpen}
        scenarios={QUICK_STARTS}
        onSelectScenario={(scenario) => {
          setTourOpen(false);
          const start = QUICK_STARTS.find((item) => item.appId === scenario.appId);
          if (start) applyQuickStart(start);
          setChatOpen(true);
        }}
        onOpenInspector={() => {
          setTourOpen(false);
          setInspectorOpen(true);
        }}
        onClose={() => setTourOpen(false)}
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
            <div
              className={styles.modalTabs}
              role="tablist"
              aria-label="Настройки"
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                const next = settingsTab === 'appearance' ? 'capabilities' : 'appearance';
                setSettingsTab(next);
                requestAnimationFrame(() => {
                  document.getElementById(`settings-tab-${next}`)?.focus();
                });
              }}
            >
              <button
                type="button"
                role="tab"
                id="settings-tab-appearance"
                aria-controls="settings-panel"
                aria-selected={settingsTab === 'appearance'}
                tabIndex={settingsTab === 'appearance' ? 0 : -1}
                onClick={() => setSettingsTab('appearance')}
              >
                Внешний вид
              </button>
              <button
                type="button"
                role="tab"
                id="settings-tab-capabilities"
                aria-controls="settings-panel"
                aria-selected={settingsTab === 'capabilities'}
                tabIndex={settingsTab === 'capabilities' ? 0 : -1}
                onClick={() => setSettingsTab('capabilities')}
              >
                Возможности
              </button>
            </div>
            <div role="tabpanel" id="settings-panel" aria-labelledby={settingsTab === 'appearance' ? 'settings-tab-appearance' : 'settings-tab-capabilities'}>
              {settingsTab === 'appearance' ? (
                <AppearancePanel
                  theme={theme}
                  accent={accent}
                  setTheme={setTheme}
                  setAccent={setAccent}
                  onReplayTour={() => {
                    setSettingsOpen(false);
                    setTourOpen(true);
                  }}
                  onClose={() => setSettingsOpen(false)}
                />
              ) : (
                <section className={styles.settings} aria-label="Возможности бэкенда">
                  <h1>Возможности бэкенда</h1>
                  <p>Что уже доступно в интерфейсе, что работает частично и что пока не подключено клиентом.</p>
                  <CapabilitiesPanel />
                  <button onClick={() => setSettingsTab('appearance')}>Назад к оформлению</button>
                </section>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
