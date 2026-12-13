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
  type PlannerDependency,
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
import { PlannerCanvas } from './PlannerCanvas';
import { nextLinkId } from './canvasEdit';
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
  buildPlannerPanelSchema,
  buildPlannerReportSchema,
  planFilterFromValue,
  viewModeFromValue,
  type PlannerFilter,
  type PlannerPanel,
  type PlannerViewMode,
} from './plannerSchema';
import styles from './project-planner.module.css';

/** Panels hosted by the canvas itself; everything else opens under the tools. */
const LINK_PANELS = new Set<PlannerPanel>(['link-add', 'link-edit', 'link-remove']);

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
  /** Latest session for queue steps that run after a re-render. */
  const sessionLive = useRef<MiniAppSession | null>(props.session);
  const [plan, setPlan] = useState<PlannerPlan>(() => planFromPayload(props.session?.payload));
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    planFromPayload(props.session?.payload).tasks[0]?.id ?? null);
  const [viewMode, setViewMode] = useState<PlannerViewMode>(
    () => (props.displayMode === 'alternate' ? 'graph' : 'timeline'),
  );
  const [planFilter, setPlanFilter] = useState<PlannerFilter>('Все');
  const [busy, setBusy] = useState(false);
  /**
   * Which form is open and where it lives: the task form sits in the selection
   * strip, the deadline form next to the header stat, links in the canvas.
   */
  const [panel, setPanel] = useState<PlannerPanel | null>(null);
  /** Link clicked on the graph: its editor opens with this id preselected. */
  const [focusLinkId, setFocusLinkId] = useState<string | null>(null);
  const [handoffOpen] = useState(true);
  const [exportOpen, setExportOpen] = useState(true);
  const [reportOpen, setReportOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  // Opening the canvas is not a server action, so it must not touch the shell's
  // session cache: the host loads the session itself. Re-sending a mirrored
  // version during mount would re-arm that loader (StrictMode runs the mount
  // effect twice and the second load saw a "missing" session again).
  const shellArmed = useRef(false);
  const shellArmedKey = useRef<string | null>(
    props.session ? sessionKey(props.session) : null,
  );
  function armShell(nextSession: MiniAppSession) {
    if (shellArmed.current) {
      props.onSessionChange(nextSession);
      return;
    }
    shellArmed.current = true;
    if (sessionKey(nextSession) === shellArmedKey.current) return;
    props.onSessionChange(nextSession);
  }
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
  /** Latest plan for queued steps; `plan` state is one render behind. */
  const planLive = useRef<PlannerPlan>(plan);
  useEffect(() => {
    planLive.current = plan;
  }, [plan]);
  /** `add_dependency` + `remove_dependency` must finish before the next pair. */
  const linkBatch = useRef(false);
  /** Extra link ids of a "remove several" form, queued after the first one. */
  const pendingRemovals = useRef<string[]>([]);
  const syncedSessionKey = useRef<string | null>(
    props.session ? sessionKey(props.session) : null,
  );

  const assessment = useMemo(() => assessPlan(plan), [plan]);
  const reportSchema = useMemo(
    () => buildPlannerReportSchema(plan, assessment, session?.state_version ?? 1, planFilter),
    [plan, assessment, session?.state_version, planFilter],
  );
  const panelSchema = useMemo(
    () => (panel
      ? buildPlannerPanelSchema({ plan, selectedTaskId, focusLinkId, panel })
      : null),
    [panel, plan, selectedTaskId, focusLinkId],
  );

  /** One reveal point for every canvas shortcut: pick a panel or close it. */
  const openPanel = useCallback((next: PlannerPanel) => {
    setPanel((current) => (current === next ? null : next));
  }, []);

  /** A schema for one panel, rendered where that panel is placed on screen. */
  const renderPanel = (target: PlannerPanel) => {
    if (panel !== target || !panelSchema) return undefined;
    return (
      <SchemaRenderer
        schema={panelSchema}
        onAction={handleSchemaAction}
        onInspect={handleSchemaInspection}
      />
    );
  };

  const closeConfirmation = useCallback(() => setConfirmationOpen(false), []);

  // The AI companion can hand a pending operation back to the app: open the
  // dialog the planner already shows for confirmation-gated changes.
  useEffect(() => {
    if (!props.onReviewRequest) return;
    props.onReviewRequest(pendingConfirmation ? () => setConfirmationOpen(true) : null);
  }, [props.onReviewRequest, pendingConfirmation]);

  useEffect(() => {
    setViewMode(props.displayMode === 'alternate' ? 'graph' : 'timeline');
  }, [props.displayMode]);

  useEffect(() => () => {
    props.onStatus?.('project-planner', null);
  }, [props.onStatus]);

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
    sessionLive.current = incoming;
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
    sessionLive.current = nextSession;
    setSession(nextSession);
    armShell(nextSession);
    if (resetPlan) adoptPlan(planFromPayload(nextSession.payload));
  }

  function commitView(view: ProjectPlannerSession, resetPlan: boolean): MiniAppSession {
    // The response echoes the plan from before this operation was applied, so
    // the view's state is rewritten to the plan the canvas just previewed. The
    // screen and the session ref therefore always describe the same state, and
    // the next request in a queue sends the matching version.
    const nextSession = toMiniAppSession(
      'project-planner',
      {
        ...view,
        state: { ...view.state, payload: planLive.current as unknown as typeof view.state.payload },
      },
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
      shellArmed.current = true;
      props.onSessionChange(nextSession);
      adoptPlan(planFromPayload(nextSession.payload), null);
      setViewMode(props.displayMode === 'alternate' ? 'graph' : 'timeline');
      setPlanFilter('Все');
      setActionNotice(`Сессия запущена, версия ${nextSession.state_version}.`);
    } catch (error) {
      setLaunchError(describeError(error));
    } finally {
      setLaunching(false);
    }
  }

  /**
   * Re-reads the session after a queued link batch, so the shell cache (and
   * with it the AI companion) knows the version the canvas just saved.
   */
  async function rearmShell() {
    const current = sessionLive.current;
    if (!current) return;
    try {
      const view = await getProjectPlannerSession(current.session_id);
      commitView(view, false);
    } catch {
      // The canvas already shows the saved plan; a stale cache is harmless.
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

  /**
   * Applies one operation. Returns `true` when the server accepted it, so a
   * queue of dependent steps can stop at the first rejected one instead of
   * writing the rest on top of a half-applied change. The session and plan are
   * read from refs: a queued step runs after the previous step re-rendered,
   * and must send the version that step produced.
   */
  async function runOperation(
    operation: FullPlannerOperation,
    fromCanvas = false,
  ): Promise<boolean> {
    if (!sessionLive.current || busyRef.current) return false;
    if (pendingConfirmation) {
      if (!fromCanvas) {
        setActionError('Сначала подтвердите или отклоните ожидающую операцию.');
        setConfirmationOpen(true);
        return false;
      }
      // A canvas gesture is the user's decision to go ahead: drop the stale
      // preview so the plan on screen matches the server again, then apply
      // the gesture. The pending gate itself stays until it is answered.
      setPendingConfirmation(null);
      setConfirmationOpen(false);
      try {
        const view = await getProjectPlannerSession(sessionLive.current.session_id);
        commitView(view, true);
      } catch {
        setActionError('Не удалось обновить план перед изменением. Повторите жест.');
        return false;
      }
    }

    const base = sessionLive.current;
    const currentPlan = planLive.current;
    let preview: PlannerPlan;
    try {
      preview = applyOperation(currentPlan, operation);
    } catch (error) {
      setActionError(describeError(error));
      setRetryOperation(null);
      return false;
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
        base.session_id,
        base.state_version,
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
        sessionLive.current = nextSession;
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
      return true;
    } catch (error) {
      adoptPlan(currentPlan);
      if (error instanceof ApiError && error.status === 409) {
        await reloadAfterConflict(error, operation);
      } else {
        setActionError(describeError(error));
        setRetryOperation(operation);
      }
      return false;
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

  /**
   * A changed dependency keeps its id; the server treats an add on an existing
   * pair as a duplicate, so the link is removed and added back in one queued
   * batch — the same path the canvas drag uses.
   */
  async function updateDependency(action: UIAction) {
    let next: FullPlannerOperation | null;
    try {
      next = buildPlannerOperation(action.action, action.payload, plan, selectedTaskId);
    } catch (error) {
      setActionError(describeError(error));
      setRetryOperation(null);
      return;
    }
    if (!next || next.action !== 'add_dependency') return;
    const previous = plan.dependencies.find((dep) => dep.id === next.dependency.id);
    if (!previous) {
      setActionError(`Связь ${next.dependency.id} не найдена в плане.`);
      return;
    }
    if (
      previous.relation === next.dependency.relation
      && previous.lag_days === next.dependency.lag_days
      && previous.from_task_id === next.dependency.from_task_id
      && previous.to_task_id === next.dependency.to_task_id
    ) {
      setActionNotice(`Связь ${previous.id} не изменилась.`);
      return;
    }
    await runLinkBatch([
      { action: 'remove_dependency', dependency_id: previous.id },
      next,
    ]);
  }

  /** "Remove several" form: the first id goes through the normal pipeline. */
  async function removeDependencies(action: UIAction) {
    pendingRemovals.current = [];
    let first: FullPlannerOperation | null;
    try {
      first = buildPlannerOperation(
        action.action,
        action.payload,
        plan,
        selectedTaskId,
        pendingRemovals,
      );
    } catch (error) {
      pendingRemovals.current = [];
      setActionError(describeError(error));
      setRetryOperation(null);
      return;
    }
    if (!first) return;
    const rest = pendingRemovals.current;
    pendingRemovals.current = [];
    if (rest.length === 0) {
      await runOperation(first);
      return;
    }
    await runLinkBatch([
      first,
      ...rest.map((id): FullPlannerOperation => ({ action: 'remove_dependency', dependency_id: id })),
    ]);
  }

  /** Runs several link operations one after another, stopping on the first error. */
  async function runLinkBatch(jobs: FullPlannerOperation[]) {
    linkBatch.current = true;
    try {
      for (const job of jobs) {
        // A rejected step leaves the rest unapplied and the error banner
        // explains the state the plan is really in.
        const applied = await runOperation(job);
        if (!applied) break;
      }
    } finally {
      linkBatch.current = false;
    }
    await rearmShell();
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
    // Selects inside forms only feed the form payload; they do not mutate.
    if (action.action.startsWith('select_')) return;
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

    if (action.action === 'update_dependency') {
      await updateDependency(action);
      return;
    }

    if (action.action === 'remove_dependencies') {
      await removeDependencies(action);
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

  const lastCommandId = useRef<number | null>(props.command?.id ?? null);
  useEffect(() => {
    const command = props.command;
    if (!command || command.id === lastCommandId.current) return;
    lastCommandId.current = command.id;
    // Export is a plain button now: the server answers without a confirmation
    // dialog, so the command runs exactly like the form button.
    void handleAction({ app_id: 'project-planner', action: 'export', payload: {} });
  }, [props.command]); // handleAction is intentionally read from the current render.

  useEffect(() => {
    const conflicts = assessment.conflicts.length;
    const critical = assessment.conflicts.filter(
      (conflict) => conflict.severity === 'critical',
    ).length;
    props.onStatus?.('project-planner', {
      conflicts,
      metrics: [
        {
          label: 'Конфликты',
          value: String(conflicts),
          tone: critical > 0 ? 'danger' : conflicts > 0 ? 'warning' : 'success',
        },
        {
          label: 'Крит. путь',
          value: `${assessment.critical_path.length} задач`,
          tone: 'accent',
        },
        {
          label: 'Длительность',
          value: `${assessment.total_duration_days} дн.`,
        },
      ],
    });
  }, [assessment, props.onStatus]);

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
        <span className={appStyles.version}>state_version {session.state_version}</span>
        <span
          className={busy ? styles.statusLine : styles.saved}
          role="status"
          aria-live="polite"
        >
          {busy ? 'Выполняю запрос…' : actionNotice ?? 'Сохранено'}
        </span>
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

      <PlannerCanvas
        plan={plan}
        assessment={assessment}
        mode={viewMode}
        selectedTaskId={selectedTaskId}
        disabled={busy}
        onSelectTask={(taskId) => {
          void handleAction({ app_id: 'project-planner', action: 'planner_select_task', payload: { value: taskId } });
        }}
        onEditTask={(taskId, patch) => {
          // Canvas gestures reuse the normal operation pipeline so versioning,
          // conflict handling and the audit trail stay identical to the forms.
          const task = plan.tasks.find((item) => item.id === taskId);
          if (!task) return;
          void runOperation({ action: 'update_task', task: { ...task, ...patch } }, true);
        }}
        onBatchEdit={(current, links) => {
          // Placing a bar changes the links that pin it. The server has no
          // `update_dependency`, so each old link is replaced by a patched one.
          // The plan allows one link per task pair, so the old one is removed
          // first and the patched one is added right after; every call is
          // queued because `runOperation` ignores a request while another is
          // in flight.
          if (linkBatch.current) return;
          const jobs: FullPlannerOperation[] = [];
          // The links the screen shows: `current` is the canvas preview, which
          // equals the plan the queue reviews step by step.
          let staged = current;
          for (const link of links) {
            const previous = staged.dependencies.find((dep) => dep.id === link.id);
            if (!previous) {
              jobs.push({ action: 'add_dependency', dependency: link });
              staged = { ...staged, dependencies: [...staged.dependencies, link] };
              continue;
            }
            if (
              previous.lag_days === link.lag_days
              && previous.relation === link.relation
              && previous.from_task_id === link.from_task_id
              && previous.to_task_id === link.to_task_id
            ) continue;
            // A fresh id keeps the audit trail readable; it is free in the
            // plan being built, not in the one rendered a moment ago.
            const replacement: PlannerDependency = {
              ...link,
              id: nextLinkId(staged, link),
            };
            jobs.push({ action: 'remove_dependency', dependency_id: previous.id });
            jobs.push({ action: 'add_dependency', dependency: replacement });
            staged = {
              ...staged,
              dependencies: staged.dependencies
                .filter((dep) => dep.id !== previous.id)
                .concat(replacement),
            };
          }
          if (jobs.length === 0) return;
          linkBatch.current = true;
          void (async () => {
            try {
              for (const job of jobs) {
                // The old link is gone and the new one is not added yet: a
                // rejected step leaves the pinned bar where it was, and the
                // error banner explains why.
                const applied = await runOperation(job, true);
                if (!applied) break;
              }
            } finally {
              linkBatch.current = false;
            }
            // Refresh the shell's session cache so the companion and the chat
            // see the schedules the canvas just saved.
            await rearmShell();
          })();
        }}
        onNotice={setActionNotice}
        onOpenTask={(taskId) => {
          void handleAction({ app_id: 'project-planner', action: 'planner_select_task', payload: { value: taskId } });
          setPanel('task');
        }}
        onFocusForm={(target) => {
          // Shortcuts on the canvas open the very form that belongs there.
          if (target === 'add') {
            setPanel('task-add');
            return;
          }
          if (target === 'task') {
            openPanel('task');
            return;
          }
          if (target === 'deadline') {
            openPanel('deadline');
            return;
          }
          // A task id from a double click or a keyboard Enter.
          setPanel('task');
        }}
        onLinkPanel={(kind, linkId) => {
          setFocusLinkId(linkId);
          const next: PlannerPanel = kind === 'add'
            ? 'link-add'
            : kind === 'remove' ? 'link-remove' : 'link-edit';
          setPanel(next);
        }}
        deadlineForm={renderPanel('deadline')}
        taskForm={renderPanel('task')}
        taskPanelOpen={panel === 'task'}
      />
      <div className={styles.toolRow}>
        <div className={styles.toolGroups}>
          <span className={styles.toolGroup}>
            <span className={styles.toolGroupLabel}>Задача</span>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'task-add'}
              onClick={() => openPanel('task-add')}
            >
              Добавить
            </button>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'task'}
              disabled={!selectedTaskId}
              title={selectedTaskId ? 'Изменить выбранную задачу' : 'Выберите задачу на канвасе'}
              onClick={() => openPanel('task')}
            >
              Изменить
            </button>
            {plan.tasks.length > 1 && (
              <button
                type="button"
                className={styles.toolButton}
                aria-expanded={panel === 'bulk-shift'}
                onClick={() => openPanel('bulk-shift')}
              >
                Массовый сдвиг
              </button>
            )}
          </span>
          <span className={styles.toolGroup}>
            <span className={styles.toolGroupLabel}>Связи</span>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'link-add'}
              disabled={plan.tasks.length < 2}
              onClick={() => openPanel('link-add')}
            >
              Добавить
            </button>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'link-edit'}
              disabled={plan.dependencies.length === 0}
              onClick={() => {
                setFocusLinkId((current) => current ?? plan.dependencies[0]?.id ?? null);
                setPanel('link-edit');
              }}
            >
              Изменить
            </button>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'link-remove'}
              disabled={plan.dependencies.length === 0}
              onClick={() => {
                setFocusLinkId((current) => current ?? plan.dependencies[0]?.id ?? null);
                setPanel('link-remove');
              }}
            >
              Удалить
            </button>
          </span>
          <button
            type="button"
            className={styles.toolButton}
            aria-expanded={panel === 'export'}
            onClick={() => openPanel('export')}
          >
            Экспорт
          </button>
          <button
            type="button"
            className={styles.toolButton}
            aria-expanded={panel === 'handoff'}
            onClick={() => openPanel('handoff')}
          >
            Итог в чат
          </button>
        </div>
        <button
          type="button"
          className={styles.formsToggle}
          aria-expanded={reportOpen}
          aria-controls="planner-report"
          title="Сводка плана: версия, конфликты и таблица задач"
          onClick={() => setReportOpen((value) => !value)}
        >
          <span className={styles.formsChevron} data-open={reportOpen ? 'true' : 'false'} aria-hidden="true">›</span>
          Отчёт
        </button>
        {exportResult !== null && (
          <button
            type="button"
            className={styles.formsToggle}
            aria-expanded={exportOpen}
            aria-controls="planner-export"
            title="Показать последний экспорт"
            onClick={() => setExportOpen((value) => !value)}
          >
            <span className={styles.formsChevron} data-open={exportOpen ? 'true' : 'false'} aria-hidden="true">›</span>
            Экспорт
          </button>
        )}
        {auditEvents.length > 0 && (
          <button
            type="button"
            className={styles.formsToggle}
            aria-expanded={auditOpen}
            aria-controls="planner-audit"
            onClick={() => setAuditOpen((value) => !value)}
          >
            <span className={styles.formsChevron} data-open={auditOpen ? 'true' : 'false'} aria-hidden="true">›</span>
            Аудит · {auditEvents.length}
          </button>
        )}
        {pendingConfirmation && (
          <button
            type="button"
            className={`${styles.formsToggle} ${styles.formsToggleAlert}`}
            onClick={() => setConfirmationOpen(true)}
            title={describePlannerOperation(pendingConfirmation.operation)}
          >
            ! Подтвердить изменение
          </button>
        )}
      </div>

      {panel && LINK_PANELS.has(panel) && panelSchema && (
        <div className={styles.formsPanel} data-panel={panel}>
          <SchemaRenderer
            schema={panelSchema}
            onAction={handleSchemaAction}
            onInspect={handleSchemaInspection}
          />
        </div>
      )}

      {panel && panel !== 'task' && !LINK_PANELS.has(panel) && panelSchema && (
        <div className={styles.formsPanel} data-panel={panel}>
          <SchemaRenderer
            schema={panelSchema}
            onAction={handleSchemaAction}
            onInspect={handleSchemaInspection}
          />
        </div>
      )}

      {reportOpen && (
        <div id="planner-report" className={styles.formsPanel} data-panel="report">
          <SchemaRenderer
            schema={reportSchema}
            onAction={handleSchemaAction}
            onInspect={handleSchemaInspection}
          />
        </div>
      )}

      {handoffOpen && handoffSummary && <HandoffSummary summary={handoffSummary} />}

      {exportOpen && exportResult !== null && (
        <section id="planner-export" className={styles.resultCard} aria-labelledby="planner-export-title">
          <div className={styles.sectionHeading}>
            <span className={styles.eyebrow}>Export</span>
            <h3 id="planner-export-title">Экспорт плана</h3>
          </div>
          <pre className={styles.json}>{formatJson(exportResult)}</pre>
        </section>
      )}

      {auditOpen && auditEvents.length > 0 && (
        <section id="planner-audit" className={styles.resultCard} aria-label="Аудит подтверждений">
          <div className={styles.sectionHeading}>
            <span className={styles.eyebrow}>Audit</span>
            <h3>Аудит подтверждений</h3>
          </div>
          <pre className={styles.json}>{formatJson(auditEvents)}</pre>
        </section>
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
