import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  confirmProjectPlanner,
  createProjectPlannerSession,
  getProjectPlannerAudit,
  getProjectPlannerSession,
  projectPlannerAction,
  runtimeHandoff,
} from '../../api';
import type {
  AuditEvent,
  ProjectPlannerConfirmation,
  ProjectPlannerFixture,
  ProjectPlannerSession,
} from '../../api/types';
import {
  applyOperation,
  assessPlan,
  type PlannerPlan,
} from '../../engines/projectPlanner';
import type { Inspection } from '../../renderer/schema';
import { SchemaRenderer, type UIAction } from '../../renderer/SchemaRenderer';
import appStyles from '../apps.module.css';
import { MiniAppScaffold } from '../MiniAppScaffold';
import {
  describeError,
  toMiniAppSession,
  type MiniAppInspectEvent,
  type MiniAppProps,
  type MiniAppSession,
} from '../types';
import { ConfirmationDialog } from './ConfirmationDialog';
import {
  PROJECT_PLANNER_FIXTURES,
  buildPlannerOperation,
  describePlannerOperation,
  isCriticalPlannerAction,
  planFromPayload,
  summarizeHandoff,
  toApiPlannerOperation,
  type FullPlannerOperation,
  type PlannerHandoffSummary,
} from './plannerActions';
import {
  buildPlannerSchema,
  planFilterFromValue,
  viewModeFromValue,
  type PlannerFilter,
  type PlannerViewMode,
} from './plannerSchema';
import styles from './project-planner.module.css';

const FIXTURE_HINTS: Record<ProjectPlannerFixture, string> = {
  'web-release': 'Большой план: дедлайн, отрицательный лаг, перегрузка исполнителя',
  'sprint-clean': 'Корректный план без конфликтов',
  'deadline-conflict': 'Последовательная цепочка срывает дедлайн',
  'cycle-conflict': 'Циклическая зависимость между задачами',
  'overlap-conflict': 'Отрицательный лаг создаёт накладку зависимостей',
};

type PendingConfirmation = {
  confirmation: ProjectPlannerConfirmation;
  operation: FullPlannerOperation;
};

function sessionKey(session: MiniAppSession): string {
  return `${session.session_id}:${session.state_version}`;
}

function exportFromConfirmation(
  confirmation: ProjectPlannerConfirmation | null | undefined,
): unknown {
  if (!confirmation) return null;
  return confirmation.export ?? confirmation;
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null';
  } catch {
    return String(value);
  }
}

function HandoffSummary({ summary }: { summary: PlannerHandoffSummary }) {
  return (
    <section className={styles.summaryCard} aria-labelledby="planner-handoff-summary">
      <div className={styles.sectionHeading}>
        <span className={styles.eyebrow}>Runtime handoff</span>
        <h3 id="planner-handoff-summary">Итог для чата</h3>
      </div>
      <dl className={styles.summaryGrid}>
        <div><dt>План</dt><dd>{summary.title}</dd></div>
        <div><dt>Версия</dt><dd>v{summary.state_version}</dd></div>
        <div><dt>Длительность</dt><dd>{summary.total_duration_days} дн.</dd></div>
        <div><dt>Конфликтов</dt><dd>{summary.conflicts.length}</dd></div>
      </dl>

      <h4>Критический путь</h4>
      {summary.critical_path.length > 0 ? (
        <>
          <p className={styles.mono}>{summary.critical_path.join(' → ')}</p>
          <p className={styles.muted}>{summary.critical_path_titles.join(' → ')}</p>
        </>
      ) : (
        <p className={styles.muted}>Критический путь не рассчитан (например, из-за цикла).</p>
      )}

      <h4>Конфликты</h4>
      {summary.conflicts.length > 0 ? (
        <ul className={styles.summaryList}>
          {summary.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}
        </ul>
      ) : (
        <p className={styles.muted}>Конфликтов не обнаружено.</p>
      )}

      <h4>Изменения сессии</h4>
      {summary.changes.length > 0 ? (
        <ul className={styles.summaryList}>
          {summary.changes.map((change, index) => <li key={index}>{change}</li>)}
        </ul>
      ) : (
        <p className={styles.muted}>В этой сессии ещё не было подтверждённых изменений.</p>
      )}
    </section>
  );
}

export function ProjectPlannerApp(props: MiniAppProps) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [session, setSession] = useState<MiniAppSession | null>(props.session);
  const [plan, setPlan] = useState<PlannerPlan>(() => planFromPayload(props.session?.payload));
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    planFromPayload(props.session?.payload).tasks[0]?.id ?? null);
  const [viewMode, setViewMode] = useState<PlannerViewMode>('graph');
  const [planFilter, setPlanFilter] = useState<PlannerFilter>('Все');
  const [busy, setBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retryOperation, setRetryOperation] = useState<FullPlannerOperation | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [exportResult, setExportResult] = useState<unknown>(null);
  const [handoffSummary, setHandoffSummary] = useState<PlannerHandoffSummary | null>(null);
  const [changes, setChanges] = useState<string[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const busyRef = useRef(false);
  const syncedSessionKey = useRef<string | null>(
    props.session ? sessionKey(props.session) : null,
  );

  const assessment = useMemo(() => assessPlan(plan), [plan]);
  const schema = useMemo(() => buildPlannerSchema({
    plan,
    assessment,
    stateVersion: session?.state_version ?? 1,
    viewMode,
    planFilter,
    selectedTaskId,
  }), [plan, assessment, session?.state_version, viewMode, planFilter, selectedTaskId]);

  const closeConfirmation = useCallback(() => setConfirmationOpen(false), []);

  useEffect(() => {
    const incoming = props.session;
    if (!incoming) return;
    if (
      session
      && incoming.session_id === session.session_id
      && incoming.state_version < session.state_version
    ) {
      return;
    }
    const key = sessionKey(incoming);
    if (key === syncedSessionKey.current) return;

    const nextPlan = planFromPayload(incoming.payload);
    syncedSessionKey.current = key;
    setSession(incoming);
    setPlan(nextPlan);
    setSelectedTaskId((current) => (
      current && nextPlan.tasks.some((task) => task.id === current)
        ? current
        : nextPlan.tasks[0]?.id ?? null
    ));
    setPendingConfirmation(null);
    setConfirmationOpen(false);
    setRetryOperation(null);
    setAuditEvents([]);
    setActionError(null);
    setActionNotice('Сессия обновлена из чата.');
  }, [props.session, session]);

  function adoptPlan(nextPlan: PlannerPlan, preferredTaskId?: string | null) {
    setPlan(nextPlan);
    setSelectedTaskId((current) => {
      const candidate = preferredTaskId === undefined ? current : preferredTaskId;
      if (candidate && nextPlan.tasks.some((task) => task.id === candidate)) {
        return candidate;
      }
      return nextPlan.tasks[0]?.id ?? null;
    });
  }

  function commitSession(nextSession: MiniAppSession, resetPlan: boolean) {
    syncedSessionKey.current = sessionKey(nextSession);
    setSession(nextSession);
    props.onSessionChange(nextSession);
    if (resetPlan) adoptPlan(planFromPayload(nextSession.payload));
  }

  function commitView(view: ProjectPlannerSession, resetPlan: boolean): MiniAppSession {
    const nextSession = toMiniAppSession(
      'project-planner',
      view,
      props.conversationId,
    );
    commitSession(nextSession, resetPlan);
    return nextSession;
  }

  async function launch(fixture: ProjectPlannerFixture) {
    if (launching) return;
    setLaunching(true);
    setLaunchError(null);
    setActionError(null);
    setActionNotice(null);
    setRetryOperation(null);
    setPendingConfirmation(null);
    setConfirmationOpen(false);
    setExportResult(null);
    setHandoffSummary(null);
    setChanges([]);
    setAuditEvents([]);
    try {
      const view = await createProjectPlannerSession({
        conversation_id: props.conversationId,
        input: { kind: 'fixture', fixture },
      });
      const nextSession = toMiniAppSession(
        'project-planner',
        view,
        props.conversationId,
      );
      syncedSessionKey.current = sessionKey(nextSession);
      setSession(nextSession);
      props.onSessionChange(nextSession);
      adoptPlan(planFromPayload(nextSession.payload), null);
      setViewMode('graph');
      setPlanFilter('Все');
      setActionNotice(`Сессия запущена, версия ${nextSession.state_version}.`);
    } catch (error) {
      setLaunchError(describeError(error));
    } finally {
      setLaunching(false);
    }
  }

  async function refreshAudit(sessionId: string) {
    try {
      const audit = await getProjectPlannerAudit(sessionId);
      setAuditEvents(audit.events.slice(-6).reverse());
    } catch {
      // Audit is supplementary; a failed refresh must not block the planner.
    }
  }

  async function reloadAfterConflict(
    error: unknown,
    operation: FullPlannerOperation | null,
  ) {
    const detail = describeError(error);
    setPendingConfirmation(null);
    setConfirmationOpen(false);
    setRetryOperation(operation);
    setActionNotice(null);
    setActionError(
      `Конфликт версий: ${detail}. Загружаю актуальное состояние — проверьте план и повторите действие.`,
    );
    if (!session) return;
    try {
      const view = await getProjectPlannerSession(session.session_id);
      const nextSession = commitView(view, true);
      setActionNotice(`Сессия перезагружена, актуальная версия ${nextSession.state_version}.`);
    } catch (reloadError) {
      setActionError(
        `Конфликт версий: ${detail}. Не удалось перезагрузить сессию: ${describeError(reloadError)}`,
      );
    }
  }

  async function runOperation(operation: FullPlannerOperation) {
    if (!session || busyRef.current) return;
    if (pendingConfirmation) {
      setActionError('Сначала подтвердите или отклоните ожидающую операцию.');
      setConfirmationOpen(true);
      return;
    }

    let preview: PlannerPlan;
    try {
      preview = applyOperation(plan, operation);
    } catch (error) {
      setActionError(describeError(error));
      setRetryOperation(null);
      return;
    }

    const critical = isCriticalPlannerAction(operation.action);
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    setRetryOperation(null);
    adoptPlan(preview);
    setActionNotice(
      critical
        ? 'Критическая операция: ожидаю подтверждение сервера…'
        : 'Сохраняю изменения…',
    );

    try {
      const view = await projectPlannerAction(
        session.session_id,
        session.state_version,
        toApiPlannerOperation(operation),
      );

      if (view.confirmation) {
        if (!view.confirmation.id) {
          throw new Error('Сервер вернул подтверждение без идентификатора');
        }
        const nextSession = toMiniAppSession(
          'project-planner',
          view,
          props.conversationId,
        );
        syncedSessionKey.current = sessionKey(nextSession);
        setSession(nextSession);
        props.onSessionChange(nextSession);
        setPendingConfirmation({ confirmation: view.confirmation, operation });
        setConfirmationOpen(true);
        setActionNotice('Критическая операция ожидает подтверждения.');
      } else {
        const nextSession = commitView(view, true);
        setChanges((current) => [...current, describePlannerOperation(operation)]);
        setActionNotice(`Сохранено, версия ${nextSession.state_version}.`);
      }
    } catch (error) {
      adoptPlan(plan);
      if (error instanceof ApiError && error.status === 409) {
        await reloadAfterConflict(error, operation);
      } else {
        setActionError(describeError(error));
        setRetryOperation(operation);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function decideConfirmation(decision: 'approve' | 'reject') {
    if (!pendingConfirmation || !session || busyRef.current) return;
    const { confirmation, operation } = pendingConfirmation;
    if (!confirmation.id) {
      setActionError('Некорректное подтверждение: отсутствует идентификатор.');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const view = await confirmProjectPlanner(
        session.session_id,
        confirmation.id,
        decision,
        session.state_version,
      );
      const nextSession = commitView(view, true);
      setPendingConfirmation(null);
      setConfirmationOpen(false);
      setRetryOperation(null);

      if (decision === 'approve') {
        setChanges((current) => [...current, describePlannerOperation(operation)]);
        if (operation.action === 'export') {
          setExportResult(exportFromConfirmation(view.confirmation));
          setActionNotice(`Экспорт подтверждён, версия ${nextSession.state_version}.`);
        } else {
          setActionNotice(`Операция подтверждена, версия ${nextSession.state_version}.`);
        }
      } else {
        setActionNotice('Операция отклонена. Локальное превью сброшено к состоянию сервера.');
      }
      void refreshAudit(nextSession.session_id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        await reloadAfterConflict(error, operation);
      } else {
        setActionError(describeError(error));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handoff() {
    if (!session || busyRef.current) return;
    if (pendingConfirmation) {
      setActionError('Сначала подтвердите или отклоните ожидающую операцию.');
      setConfirmationOpen(true);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    setRetryOperation(null);
    try {
      const result = await runtimeHandoff({
        app_id: 'project-planner',
        session_id: session.session_id,
        version: session.state_version,
      });
      setHandoffSummary(
        summarizeHandoff(plan, assessment, changes, session.state_version),
      );
      setActionNotice('Итог возвращён в чат.');
      props.onHandoff(result);
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleAction(action: UIAction) {
    const value = typeof action.payload.value === 'string' ? action.payload.value : '';
    if (action.action === 'planner_view_mode') {
      setViewMode(viewModeFromValue(value));
      return;
    }
    if (action.action === 'planner_filter_tasks') {
      setPlanFilter(planFilterFromValue(value));
      return;
    }
    if (action.action === 'planner_select_task') {
      setSelectedTaskId(value && value !== '—' ? value : null);
      return;
    }
    if (busyRef.current) return;
    if (pendingConfirmation) {
      setActionError('Сначала подтвердите или отклоните ожидающую операцию.');
      setConfirmationOpen(true);
      return;
    }
    if (action.action === 'handoff') {
      await handoff();
      return;
    }

    let operation: FullPlannerOperation | null;
    try {
      operation = buildPlannerOperation(action.action, action.payload, plan, selectedTaskId);
    } catch (error) {
      setActionError(describeError(error));
      setRetryOperation(null);
      return;
    }
    if (!operation) {
      setActionError(`Неизвестное действие: ${action.action}`);
      return;
    }
    await runOperation(operation);
  }

  const handleSchemaInspection = useCallback((inspection: Inspection) => {
    const event: MiniAppInspectEvent = {
      kind: 'schema',
      appId: 'project-planner',
      inspection,
    };
    props.onInspect(event);
  }, [props.onInspect]);

  function handleSchemaAction(action: UIAction) {
    const event: MiniAppInspectEvent = {
      kind: 'action',
      appId: 'project-planner',
      action,
    };
    props.onInspect(event);
    void handleAction(action);
  }

  if (!session) {
    return (
      <MiniAppScaffold
        appId="project-planner"
        title="Открыть Project Planner"
        hint="Запустите фикстуру: чистый спринт, срыв дедлайна, цикл зависимостей или накладка по отрицательному лагу."
        session={null}
        launching={launching}
        launchError={launchError}
        onHandoff={props.onHandoff}
        onInspect={props.onInspect}
        launchControls={
          <div className={`${appStyles.controls} ${styles.launchGrid}`}>
            {PROJECT_PLANNER_FIXTURES.map((fixture) => (
              <button
                key={fixture}
                type="button"
                disabled={launching}
                title={FIXTURE_HINTS[fixture]}
                onClick={() => void launch(fixture)}
              >
                Фикстура {fixture}
              </button>
            ))}
          </div>
        }
      />
    );
  }

  return (
    <section
      className={`${appStyles.session} ${styles.page}`}
      aria-label="Project Planner: сессия"
      aria-busy={busy}
    >
      <div className={appStyles.sessionBar}>
        <span>Сессия</span>
        <code>{session.session_id}</code>
        <span className={appStyles.version}>версия {session.state_version}</span>
      </div>

      <div className={styles.statusLine} role="status" aria-live="polite">
        {busy ? 'Выполняю запрос…' : actionNotice ?? 'Локальный план синхронизирован с сервером.'}
      </div>

      {actionError && (
        <div className={styles.errorBanner} role="alert">
          <span>{actionError}</span>
          {retryOperation && (
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={busy}
              onClick={() => void runOperation(retryOperation)}
            >
              Повторить
            </button>
          )}
        </div>
      )}

      {pendingConfirmation && !confirmationOpen && (
        <div className={styles.pendingBanner} role="status">
          <span>
            Ожидает решения: {describePlannerOperation(pendingConfirmation.operation)}.
          </span>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => setConfirmationOpen(true)}
          >
            Открыть подтверждение
          </button>
        </div>
      )}

      <SchemaRenderer
        schema={schema}
        onAction={handleSchemaAction}
        onInspect={handleSchemaInspection}
      />

      {handoffSummary && <HandoffSummary summary={handoffSummary} />}

      {exportResult !== null && (
        <section className={styles.resultCard} aria-labelledby="planner-export-title">
          <div className={styles.sectionHeading}>
            <span className={styles.eyebrow}>Export</span>
            <h3 id="planner-export-title">Экспорт плана</h3>
          </div>
          <pre className={styles.json}>{formatJson(exportResult)}</pre>
        </section>
      )}

      {auditEvents.length > 0 && (
        <details className={styles.audit}>
          <summary>Аудит подтверждений</summary>
          <pre className={styles.json}>{formatJson(auditEvents)}</pre>
        </details>
      )}

      {confirmationOpen && pendingConfirmation && (
        <ConfirmationDialog
          confirmation={pendingConfirmation.confirmation}
          operation={pendingConfirmation.operation}
          busy={busy}
          error={actionError}
          onApprove={() => void decideConfirmation('approve')}
          onReject={() => void decideConfirmation('reject')}
          onClose={closeConfirmation}
        />
      )}
    </section>
  );
}
