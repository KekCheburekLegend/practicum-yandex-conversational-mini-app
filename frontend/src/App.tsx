import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import styles from './App.module.css';
import { StudioIcon } from './StudioIcon';
import { AuthPanel } from './auth/AuthPanel';
import { AppearancePanel } from './settings/AppearancePanel';
import { useAppearance } from './settings/useAppearance';
import {
  getConversationHistory,
  me,
  ApiError,
  listConversations,
  routeMessage,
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
import { getMiniApp, isAppId, miniAppRegistry } from './apps/registry';
import { fetchMiniAppSession } from './apps/sessions';
import { describeError, type MiniAppSession } from './apps/types';
import type { Inspection } from './renderer/schema';
import type { UIAction } from './renderer/SchemaRenderer';

type ConnectionState = 'checking' | 'online' | 'offline' | 'unauthenticated';
type HistoryMode = 'remote' | 'local';
type ChatRole = 'user' | 'studio';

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
  messages: ChatMessageView[];
  sessions: ConversationSessionSummary[];
  activeSessionId: string | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface AppInspectState {
  schema?: Inspection;
  action?: UIAction;
}

function newConversation(): ConversationView {
  return {
    id: crypto.randomUUID(),
    remoteId: null,
    title: 'Новый диалог',
    messages: [],
    sessions: [],
    activeSessionId: null,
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
    messages: [],
    sessions: summary.sessions ?? [],
    activeSessionId: summary.active_session_id ?? null,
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
    messages: history.messages.map(historyMessageToView),
    sessions,
    activeSessionId: history.active_session_id ?? sessions.at(-1)?.session_id ?? null,
    loaded: true,
    loading: false,
    error: null,
  };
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

function InspectPanel({
  route,
  inspect,
  session,
}: {
  route: RouteInfo | null;
  inspect?: AppInspectState;
  session: MiniAppSession | null;
}) {
  const app = getMiniApp(route?.appId);
  const schema = inspect?.schema;
  const action = inspect?.action;
  return (
    <details className={styles.inspectPanel}>
      <summary>Inspect</summary>
      <dl className={styles.inspectGrid}>
        <div><dt>Маршрут</dt><dd>{route ? routeStatusLabel(route.status) : '—'}</dd></div>
        <div><dt>Приложение</dt><dd>{app?.name ?? '—'}</dd></div>
        <div>
          <dt>Уверенность</dt>
          <dd>{typeof route?.confidence === 'number' ? `${Math.round(route.confidence * 100)}%` : '—'}</dd>
        </div>
        <div>
          <dt>Задержка</dt>
          <dd>{typeof route?.latencyMs === 'number' ? `${route.latencyMs} мс` : '—'}</dd>
        </div>
        <div><dt>Trace</dt><dd>{route?.traceId != null ? `#${route.traceId}` : '—'}</dd></div>
        <div>
          <dt>Схема</dt>
          <dd>{schema ? (schema.valid ? 'валидна' : `ошибок: ${schema.errors.length}`) : '—'}</dd>
        </div>
        <div><dt>Версия</dt><dd>{session ? `v${session.state_version}` : '—'}</dd></div>
        <div><dt>Причина</dt><dd>{route?.reason ?? '—'}</dd></div>
      </dl>
      {schema && !schema.valid && (
        <ul className={styles.inspectErrors}>
          {schema.errors.slice(0, 5).map((error, index) => (
            <li key={index}>{error.path} — {error.message}</li>
          ))}
        </ul>
      )}
      {action && <pre aria-label="Последнее действие">{JSON.stringify(action, null, 2)}</pre>}
    </details>
  );
}

export function App() {
  const [conversations, setConversations] = useState<ConversationView[]>(() => [newConversation()]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [activeApp, setActiveApp] = useState<AppId>('data-explorer');
  const [authAttempt, setAuthAttempt] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<'chat' | 'app'>('chat');
  const { theme, accent, light, setTheme, setAccent } = useAppearance();

  const [user, setUser] = useState<User | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [historyMode, setHistoryMode] = useState<HistoryMode>('local');
  const [sending, setSending] = useState(false);
  const [sessionCache, setSessionCache] = useState<
    Record<string, Partial<Record<AppId, MiniAppSession>>>
  >({});
  const [loadingSessionKey, setLoadingSessionKey] = useState<string | null>(null);
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [sessionRetry, setSessionRetry] = useState(0);
  const [inspectByApp, setInspectByApp] = useState<Partial<Record<AppId, AppInspectState>>>({});
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const endOfMessages = useRef<HTMLDivElement>(null);
  const historyLoading = useRef(new Set<string>());
  const sessionLoading = useRef(new Set<string>());
  const failedSessions = useRef(new Set<string>());

  const conversation = conversations.find((item) => item.id === activeId) ?? conversations[0];
  const application = getMiniApp(activeApp) ?? miniAppRegistry[0];
  const activeSession = conversation.remoteId
    ? sessionCache[conversation.remoteId]?.[activeApp] ?? null
    : null;
  const sessionRef = conversation.sessions.find((item) => item.app_id === activeApp);
  const sessionKey = sessionRef
    ? `${conversation.id}:${sessionRef.session_id}`
    : null;
  const sessionError = sessionKey ? sessionErrors[sessionKey] : undefined;
  const isSessionLoading = sessionKey !== null && loadingSessionKey === sessionKey;
  const latestRoute = [...conversation.messages].reverse().find((message) => message.route)?.route ?? null;
  const activeInspect = inspectByApp[activeApp];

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

  useEffect(() => {
    if (conversation.messages.length > 0) endOfMessages.current?.scrollIntoView({ block: 'nearest' });
  }, [conversation.id, conversation.messages.length]);

  useEffect(() => {
    setInspectByApp({});
    setHighlightedMessageId(null);
  }, [activeId]);

  useEffect(() => {
    const target = conversations.find((item) => item.id === activeId) ?? conversations[0];
    if (!target?.remoteId || target.loaded || target.loading) return;
    if (historyLoading.current.has(target.id)) return;
    void loadHistory(target);
  }, [activeId, conversations]);

  const remoteConversationId = conversation.remoteId;
  useEffect(() => {
    if (!remoteConversationId || !sessionRef || !sessionKey) return;
    if (sessionCache[remoteConversationId]?.[activeApp]) return;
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
            [activeApp]: session,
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
      cancelled = true;
    };
  }, [activeApp, remoteConversationId, sessionKey, sessionRef, sessionCache, sessionRetry]);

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
    setSidebarOpen(false);
    setWorkspaceView('chat');
  }

  function selectConversation(id: string) {
    setWorkspaceView('chat');
    setActiveId(id);
    setDraft('');
    setSidebarOpen(false);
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
    setWorkspaceView('app');
    setActiveApp(appId);
    setSettingsOpen(false);
  }

  const handleSessionChange = useCallback((session: MiniAppSession) => {
    const conversationId = session.conversation_id;
    const appId = isAppId(session.app_id) ? session.app_id : null;
    if (!conversationId || !appId) return;
    setSessionCache((previous) => ({
      ...previous,
      [conversationId]: {
        ...previous[conversationId],
        [appId]: session,
      },
    }));
    setConversations((items) => items.map((item) =>
      item.remoteId === conversationId || (!item.remoteId && item.id === conversationId)
        ? {
            ...item,
            remoteId: item.remoteId ?? conversationId,
            sessions: upsertSession(item.sessions, session),
            activeSessionId: session.session_id,
          }
        : item,
    ));
  }, []);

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

  async function handleHandoff(result: unknown) {
    setWorkspaceView('chat');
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

  const ApplicationComponent = application.component;

  return (
    <div className={`${styles.shell} ${light ? styles.light : ''}`}
      style={{ '--accent': accent } as CSSProperties}>
      <aside id="conversations" className={`${styles.sidebar} ${sidebarOpen ? styles.sidebarOpen : ''}`} aria-label="Диалоги">
        <div className={styles.sidebarHeading}><span className={styles.logo}><StudioIcon name="studio" /></span><strong>Studio<span className={styles.brandCaption}>Conversational workspace</span></strong>
          <button className={styles.closeSidebar} aria-label="Закрыть список диалогов" onClick={() => setSidebarOpen(false)}>×</button>
        </div>
        <button className={styles.newChat} onClick={createConversation}><StudioIcon name="plus" /> Новый диалог</button>
        <p className={styles.caption}>Диалоги</p>
        <nav className={styles.conversations}>
          {conversations.map((item) => <button key={item.id} title={item.title}
            aria-current={item.id === conversation.id ? 'page' : undefined}
            onClick={() => selectConversation(item.id)}>
            <StudioIcon name="conversation" /><span>{item.title}</span>
          </button>)}
        </nav>
        <p className={styles.sidebarNote}>
          {historyMode === 'remote'
            ? 'История диалогов синхронизирована с сервером.'
            : 'Нет подключения к серверу. Диалоги доступны до закрытия вкладки.'}
        </p>
        <footer>
          <button type="button" className={styles.settingsLink} aria-label="Настройки оформления" aria-pressed={settingsOpen} onClick={() => { setSettingsOpen(true); setSidebarOpen(false); }}><StudioIcon name="settings" />Настройки оформления</button>
          <span>Conversational Mini-App Studio</span>
        </footer>
      </aside>
      <a className={styles.skipLink} href="#workspace-main">К рабочему пространству</a>
      <main id="workspace-main" className={styles.main} tabIndex={-1}>
        <header className={styles.header}>
          <button className={styles.menuButton} aria-label="Список диалогов" aria-controls="conversations"
            aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)}>☰</button>
          <nav className={styles.tabs} aria-label="Mini-app">
            {miniAppRegistry.map((item) => <button key={item.appId} aria-pressed={!settingsOpen && item.appId === activeApp}
              onClick={() => openApp(item.appId)}><StudioIcon name={item.appId} />{item.name}</button>)}
          </nav>
          <span
            className={`${styles.demo} ${connection === 'offline' ? styles.demoOffline : ''}`}
            title={user ? `${user.display_name} (${user.username})` : 'Локальная демонстрация'}
          >
            {connection === 'checking' ? 'Подключение…' : connection === 'online' ? 'Онлайн' : connection === 'unauthenticated' ? 'Нужен вход' : 'Офлайн-демо'}
          </span>
          <button type="button" className={styles.mobileSettings} aria-label="Настройки оформления" onClick={() => setSettingsOpen(true)}><StudioIcon name="settings" /></button>
        </header>
        {connection === 'unauthenticated' ? <AuthPanel onAuthenticated={() => { setConnection('checking'); setAuthAttempt(value => value + 1); }} /> : settingsOpen ? <AppearancePanel theme={theme} accent={accent} setTheme={setTheme} setAccent={setAccent} onClose={() => setSettingsOpen(false)} /> : <div className={`${styles.workspace} ${workspaceView === 'app' ? styles.showApp : styles.showChat}`}>
          <nav className={styles.viewSwitch} aria-label="Вид рабочего пространства">
            <button type="button" aria-pressed={workspaceView === 'chat'} onClick={() => setWorkspaceView('chat')}><StudioIcon name="chat" />Чат</button>
            <button type="button" aria-pressed={workspaceView === 'app'} onClick={() => setWorkspaceView('app')}><StudioIcon name={activeApp} />Приложение</button>
          </nav>
          <section className={styles.chat} aria-label="Чат">
            <div className={styles.chatHeading}><StudioIcon name="chat" /><span>Диалог со Studio</span><span className={styles.chatCount}>{conversation.messages.length}</span></div>
            <div className={styles.messages}>
              {conversation.loading && <p className={styles.notice} role="status">Загружаю историю диалога…</p>}
              {conversation.error && <div className={styles.notice} role="alert">
                Не удалось загрузить историю: {conversation.error}
                <button type="button" onClick={retryHistory}>Повторить</button>
              </div>}
              {conversation.messages.length === 0 && !conversation.loading && <div className={styles.welcome}>
                <h1>Новый диалог</h1>
                <p>Что нужно сделать? Напишите запрос или начните с примера.</p>
                <div className={styles.suggestions}>
                  {miniAppRegistry.map((item) => <button key={item.appId} onClick={() => {
                    setActiveApp(item.appId);
                    setDraft(item.appId === 'data-explorer' ? 'Покажи продажи и помоги сравнить сценарии' : item.appId === 'project-planner' ? 'Помоги составить план проекта и проверить зависимости' : 'Помоги проверить утверждения и собрать источники');
                  }}><span className={styles.suggestionIcon}><StudioIcon name={item.appId} /></span><span className={styles.suggestionText}><strong>{item.appId === 'data-explorer' ? 'Разобрать данные' : item.appId === 'project-planner' ? 'Спланировать проект' : 'Проверить исследование'}</strong><span>{item.name}</span></span><span aria-hidden="true">↗</span></button>)}
                </div>
              </div>}
              <div role="log" aria-label="Сообщения" aria-live="polite" aria-relevant="additions">
                {conversation.messages.map((message) => {
                  const app = getMiniApp(message.appId);
                  return <article key={message.id}
                    className={`${styles.message} ${message.role === 'user' ? styles.userMessage : ''} ${message.id === highlightedMessageId ? styles.selectedMessage : ''}`}>
                    <strong>{message.role === 'user' ? 'Вы' : 'Studio'}</strong>
                    <p>{message.content}</p>
                    {message.route && <RouteMeta route={message.route} />}
                    {app && <div className={styles.launchCard}>
                      <div><span>Приложение</span><strong>{app.name}</strong></div>
                      <button type="button" className={styles.launchButton} onClick={() => openApp(app.appId)}>
                        Открыть mini-app ↗
                      </button>
                    </div>}
                    {message.candidates && message.candidates.length > 0 && <div className={styles.candidates}>
                      {message.candidates.map((candidate) => {
                        const candidateApp = getMiniApp(candidate);
                        return <button key={candidate} type="button" disabled={sending}
                          onClick={() => void selectManualApp(message.id, candidate)}>
                          {candidateApp?.name ?? candidate}
                        </button>;
                      })}
                    </div>}
                    {message.handoff != null && <details className={styles.handoffDetails}>
                      <summary>Итог mini-app</summary>
                      <pre>{JSON.stringify(message.handoff, null, 2)}</pre>
                    </details>}
                  </article>;
                })}
              </div>
              <div ref={endOfMessages} />
            </div>
            <form className={styles.composer} onSubmit={sendMessage}>
              <label className={styles.composerLabel} htmlFor="message">Сообщение для Studio</label>
              <div><textarea id="message" value={draft} name="message" maxLength={4000} rows={2}
                disabled={sending || conversation.loading}
                onChange={(event) => setDraft(event.target.value)} placeholder="Например, сравни продажи за два месяца…"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }} />
                <button type="submit" disabled={!draft.trim() || sending || conversation.loading} aria-label="Отправить сообщение"><StudioIcon name="send" /></button>
              </div>
              <small>Enter — отправить, Shift + Enter — новая строка</small>
            </form>
          </section>
          <section className={styles.appPanel} aria-labelledby="app-title">
            <div className={styles.panelHeading}><span><StudioIcon name={activeApp} />Рабочее пространство</span><span className={styles.appBadge}>Mini-app</span></div>
            <h2 id="app-title">{application.name}</h2>
            <p>{application.description}</p>
            {conversation.loading
              ? <p className={styles.notice} role="status">Загружаю диалог…</p>
              : isSessionLoading
                ? <p className={styles.notice} role="status">Загружаю сессию {application.name}…</p>
                : <>
                    <ApplicationComponent
                      key={`${conversation.id}:${activeApp}`}
                      appId={activeApp}
                      conversationId={conversation.remoteId ?? conversation.id}
                      session={activeSession}
                      onSessionChange={handleSessionChange}
                      onHandoff={(result) => void handleHandoff(result)}
                      onInspect={handleInspect}
                    />
                    {sessionError && <div className={styles.notice} role="alert">
                      Не удалось загрузить сессию: {sessionError}
                      <button type="button" onClick={retrySession}>Повторить</button>
                    </div>}
                  </>}
            <InspectPanel route={latestRoute} inspect={activeInspect} session={activeSession} />
          </section>
        </div>}
        <p className={styles.disclaimer}>Самостоятельная платформа. Обязательная или официальная интеграция с ChatGPT/OpenAI отсутствует.</p>
      </main>
    </div>
  );
}
