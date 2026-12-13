import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  confirmResearchBoard,
  createResearchBoardSession,
  getResearchBoardSession,
  researchBoardAction,
  runtimeHandoff,
} from '../../api';
import type {
  ResearchBoardOperation,
  ResearchBoardSession,
} from '../../api/types';
import {
  assessBoard,
  buildHandoffPreview,
  boardSummary,
  type Board,
  type BoardFilter,
  type HandoffPreview,
} from '../../engines/researchBoard';
import { SchemaRenderer, type UIAction } from '../../renderer/SchemaRenderer';
import type { Inspection } from '../../renderer/schema';
import { MiniAppScaffold } from '../MiniAppScaffold';
import {
  describeError,
  toMiniAppSession,
  type MiniAppInspectEvent,
  type MiniAppProps,
} from '../types';
import { boardFromPayload, isBoardFilter } from './board';
import { BoardCanvas } from './BoardCanvas';
import {
  isCriticalOperation,
  operationFromAction,
  operationLabel,
} from './operations';
import { buildResearchBoardSchema } from './schema';
import styles from './research-board.module.css';

const FIXTURE = 'urban-trees' as const;
const CONFLICT_MESSAGE =
  'Доска изменилась или подтверждение устарело. Данные обновлены — проверьте доску и повторите действие.';

type PendingConfirmation = {
  id: string;
  expectedVersion: number;
  operation: ResearchBoardOperation;
};

type ExportResult = {
  version: number;
  snapshot: unknown;
  usedFallback: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function confirmationFrom(
  value: unknown,
): Omit<PendingConfirmation, 'operation'> | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id : null;
  if (!id) return null;
  return {
    id,
    expectedVersion:
      typeof value.expected_version === 'number' ? value.expected_version : 0,
  };
}

function extractExport(value: unknown): unknown | undefined {
  return isRecord(value) && 'export' in value ? value.export : undefined;
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null';
  } catch {
    return String(value);
  }
}

function confirmationTitle(operation: ResearchBoardOperation): string {
  switch (operation.action) {
    case 'delete_claim':
      return 'Удалить утверждение?';
    case 'bulk_delete_links':
      return 'Удалить связи?';
    case 'export':
      return 'Экспортировать доску?';
    default:
      return 'Подтвердить критическое действие?';
  }
}

function Modal({
  title,
  children,
  actions,
  busy,
  onClose,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  busy: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = dialogRef.current?.querySelector<HTMLElement>('button, input, select');
    first?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h2 id={titleId}>{title}</h2>
        {children}
        <div className={styles.dialogActions}>{actions}</div>
      </div>
    </div>
  );
}

export function ResearchBoardApp(props: MiniAppProps) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(() =>
    props.session ? boardFromPayload(props.session.payload) : null,
  );
  const [filter, setFilter] = useState<BoardFilter>('Все');
  const [showContradictions, setShowContradictions] = useState(false);
  const [formsOpen, setFormsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [handoffWarning, setHandoffWarning] = useState<HandoffPreview | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handingOff, setHandingOff] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const { session, onSessionChange, onHandoff, onInspect } = props;

  const applyView = useCallback(
    (view: ResearchBoardSession) => {
      setBoard(boardFromPayload(view.state.payload));
      onSessionChange(toMiniAppSession('research-board', view, props.conversationId));
    },
    [onSessionChange, props.conversationId],
  );

  useEffect(() => {
    setBoard(session ? boardFromPayload(session.payload) : null);
  }, [session]);

  const currentBoard = useMemo(
    () => board ?? (session ? boardFromPayload(session.payload) : null),
    [board, session],
  );

  const summary = useMemo(
    () => (currentBoard ? boardSummary(currentBoard) : null),
    [currentBoard],
  );

  const assessment = useMemo(
    () => (currentBoard ? assessBoard(currentBoard) : null),
    [currentBoard],
  );

  const schema = useMemo(() => {
    if (!currentBoard || !session) return null;
    return buildResearchBoardSchema({
      board: currentBoard,
      stateVersion: session.state_version,
      filter,
      showContradictions,
    });
  }, [currentBoard, filter, session, showContradictions]);

  const handleSchemaInspection = useCallback(
    (inspection: Inspection) => {
      const event: MiniAppInspectEvent = {
        kind: 'schema',
        appId: 'research-board',
        inspection,
      };
      onInspect(event);
    },
    [onInspect],
  );

  const inspectAction = useCallback(
    (action: UIAction) => {
      const event: MiniAppInspectEvent = {
        kind: 'action',
        appId: 'research-board',
        action,
      };
      onInspect(event);
    },
    [onInspect],
  );

  async function launch() {
    setLaunching(true);
    setLaunchError(null);
    try {
      const view = await createResearchBoardSession({
        conversation_id: props.conversationId,
        input: { kind: 'fixture', fixture: FIXTURE },
      });
      setBoard(boardFromPayload(view.state.payload));
      setFilter('Все');
      setShowContradictions(false);
      props.onSessionChange(
        toMiniAppSession('research-board', view, props.conversationId),
      );
    } catch (launchFailure) {
      setLaunchError(describeError(launchFailure));
    } finally {
      setLaunching(false);
    }
  }

  function isConflict(errorValue: unknown): boolean {
    return errorValue instanceof ApiError && errorValue.status === 409;
  }

  function reloadBoard(): Promise<boolean> {
    if (!session) return Promise.resolve(false);
    const sessionId = session.session_id;
    setRefreshing(true);
    return getResearchBoardSession(sessionId)
      .then((view) => {
        applyView(view);
        return true;
      })
      .catch((reloadError: unknown) => {
        setError(describeError(reloadError));
        return false;
      })
      .finally(() => {
        setRefreshing(false);
      });
  }

  async function recoverFromConflict() {
    setError(null);
    const reloaded = await reloadBoard();
    setConflict(
      reloaded
        ? CONFLICT_MESSAGE
        : `${CONFLICT_MESSAGE} Не удалось загрузить актуальную доску — обновите страницу.`,
    );
  }

  async function submitOperation(operation: ResearchBoardOperation) {
    if (!session || busy) return;
    setBusy(true);
    setError(null);
    setConflict(null);
    try {
      const view = await researchBoardAction(
        session.session_id,
        session.state_version,
        operation,
      );
      const confirmation = confirmationFrom(view.confirmation);
      if (confirmation) {
        setPending({ ...confirmation, operation });
      } else if (isCriticalOperation(operation)) {
        setError('Критическое действие не получило подтверждения. Доска перезагружена.');
        await reloadBoard();
      } else {
        applyView(view);
      }
    } catch (actionError) {
      if (isConflict(actionError)) {
        await recoverFromConflict();
      } else {
        setError(describeError(actionError));
      }
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision: 'approve' | 'reject') {
    if (!pending || !session || confirming) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      const view = await confirmResearchBoard(
        session.session_id,
        pending.id,
        decision,
        session.state_version,
      );
      applyView(view);
      setPending(null);
      if (decision === 'approve' && pending.operation.action === 'export') {
        const snapshot = extractExport(view.confirmation);
        setExportResult({
          version: view.state.state_version,
          snapshot: snapshot === undefined ? view.state : snapshot,
          usedFallback: snapshot === undefined,
        });
      }
    } catch (decisionError) {
      if (isConflict(decisionError)) {
        setPending(null);
        await recoverFromConflict();
      } else {
        setConfirmError(describeError(decisionError));
      }
    } finally {
      setConfirming(false);
    }
  }

  function requestHandoff() {
    if (!session || !currentBoard || handingOff) return;
    setHandoffError(null);
    const preview = buildHandoffPreview(currentBoard);
    if (preview.unsourced.length > 0) {
      setHandoffWarning(preview);
      return;
    }
    void performHandoff();
  }

  async function performHandoff() {
    if (!session || handingOff) return;
    setHandingOff(true);
    setHandoffError(null);
    try {
      const result = await runtimeHandoff({
        app_id: 'research-board',
        session_id: session.session_id,
        version: session.state_version,
      });
      setHandoffWarning(null);
      onHandoff(result);
    } catch (handoffFailure) {
      setHandoffError(describeError(handoffFailure));
    } finally {
      setHandingOff(false);
    }
  }

  function handleAction(action: UIAction) {
    inspectAction(action);
    if (!session || !currentBoard) return;
    if (busy || refreshing || confirming || pending || handoffWarning || exportResult) return;

    if (action.action === 'filter_claims') {
      const value = action.payload.value;
      if (isBoardFilter(value)) setFilter(value);
      return;
    }
    if (action.action === 'handoff') {
      requestHandoff();
      return;
    }
    if (action.action.startsWith('select_')) return;

    let operation: ResearchBoardOperation;
    try {
      operation = operationFromAction(action, currentBoard);
    } catch (formError) {
      setError(describeError(formError));
      return;
    }
    void submitOperation(operation);
  }

  const lastCommandId = useRef<number | null>(props.command?.id ?? null);

  useEffect(() => {
    const command = props.command;
    if (!command || command.id === lastCommandId.current) return;
    lastCommandId.current = command.id;
    if (command.kind === 'export') {
      handleAction({ app_id: 'research-board', action: 'export', payload: {} });
    } else {
      setSaveNotice('Доска сохраняется на сервере после каждой операции.');
    }
  }, [props.command]); // handleAction reads the current board/session render.

  useEffect(() => {
    if (!summary) return;
    props.onStatus?.('research-board', {
      conflicts: summary.contradictions,
      synthesis: summary.claims > 0
        ? Math.round((summary.confirmed / summary.claims) * 100)
        : 0,
      metrics: [
        {
          label: 'Verified Claims',
          value: String(summary.confirmed),
          tone: 'success',
        },
        {
          label: 'Contradictions',
          value: String(summary.contradictions),
          tone: summary.contradictions > 0 ? 'danger' : 'default',
        },
        {
          label: 'Unsourced',
          value: String(summary.unsourced),
          tone: summary.unsourced > 0 ? 'warning' : 'default',
        },
      ],
    });
  }, [summary, props.onStatus]);

  useEffect(() => () => {
    props.onStatus?.('research-board', null);
  }, [props.onStatus]);

  if (!session) {
    return (
      <MiniAppScaffold
        appId="research-board"
        title="Открыть Research Board"
        hint="Запустите фикстуру urban-trees с утверждениями, источниками и доказательствами."
        session={null}
        launching={launching}
        launchError={launchError}
        onHandoff={onHandoff}
        onInspect={onInspect}
        launchControls={
          <div className={styles.launchControls}>
            <button type="button" disabled={launching} onClick={() => void launch()}>
              Фикстура {FIXTURE}
            </button>
          </div>
        }
      />
    );
  }

  return (
    <section
      className={styles.session}
      aria-label="Research Board: сессия"
      aria-busy={busy || refreshing || confirming || handingOff}
    >
      <div className={styles.sessionBar}>
        <span>Сессия</span>
        <code>{session.session_id}</code>
        <span className={styles.version}>версия {session.state_version}</span>
        {summary && (
          <button
            type="button"
            className={styles.contradictionChip}
            aria-expanded={formsOpen && showContradictions}
            aria-label={`Неразрешённые противоречия: ${summary.contradictions}. ${
              showContradictions ? 'Скрыть список' : 'Показать список'
            }`}
            onClick={() => {
              if (showContradictions) {
                setShowContradictions(false);
              } else {
                // The list lives in the forms panel, so opening it must open the panel.
                setShowContradictions(true);
                setFormsOpen(true);
              }
            }}
          >
            Противоречия: {summary.contradictions}
          </button>
        )}
        {busy && <span className={styles.status} role="status">Сохраняю изменения…</span>}
        {refreshing && <span className={styles.status} role="status">Обновляю доску…</span>}
        {handingOff && <span className={styles.status} role="status">Возвращаю итог…</span>}
        {saveNotice && <span className={styles.status} role="status">{saveNotice}</span>}
      </div>

      {error && (
        <p className={styles.error} role="alert">{error}</p>
      )}

      {conflict && (
        <div className={styles.notice} role="alert">
          <span>{conflict}</span>
          <button
            type="button"
            onClick={() => {
              setConflict(null);
              setError(null);
              void reloadBoard();
            }}
            disabled={refreshing}
          >
            Обновить доску
          </button>
        </div>
      )}

      {handoffError && !handoffWarning && (
        <p className={styles.error} role="alert">{handoffError}</p>
      )}

      {currentBoard && assessment && (
        <BoardCanvas
          board={currentBoard}
          assessment={assessment}
          filter={filter}
          mode={props.displayMode === 'alternate' ? 'graph' : 'kanban'}
          onFilter={(next) => setFilter(next)}
        />
      )}

      {schema ? (
        <div className={styles.formsBlock}>
          <button
            type="button"
            className={styles.formsToggle}
            aria-expanded={formsOpen}
            aria-controls="board-forms"
            onClick={() => setFormsOpen((value) => !value)}
          >
            <span className={styles.formsChevron} data-open={formsOpen ? 'true' : 'false'} aria-hidden="true">›</span>
            Утверждения, источники и связи
          </button>
          {formsOpen && (
            <div id="board-forms" className={styles.board}>
              <SchemaRenderer
                schema={schema}
                onAction={handleAction}
                onInspect={handleSchemaInspection}
              />
            </div>
          )}
        </div>
      ) : (
        <p className={styles.status} role="status">Готовлю доску…</p>
      )}

      {pending && (
        <Modal
          title={confirmationTitle(pending.operation)}
          busy={confirming}
          onClose={() => {
            if (!confirming) {
              setPending(null);
              setConfirmError(null);
            }
          }}
          actions={
            <>
              <button
                type="button"
                onClick={() => void decide('reject')}
                disabled={confirming}
              >
                Отклонить
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => void decide('approve')}
                disabled={confirming}
              >
                {confirming ? 'Выполняю…' : 'Подтвердить'}
              </button>
            </>
          }
        >
          <p>
            {operationLabel(pending.operation)} требует подтверждения. Проверьте детали
            операции перед продолжением.
          </p>
          <pre aria-label="Детали операции">
            {jsonText({
              confirmation_id: pending.id,
              expected_version: pending.expectedVersion || session.state_version,
              operation: pending.operation,
            })}
          </pre>
          {pending.operation.action === 'delete_claim' && (
            <p className={styles.dialogHint}>
              Удаление утверждения каскадно удалит его связи и решения.
            </p>
          )}
          {pending.operation.action === 'bulk_delete_links' && (
            <p className={styles.dialogHint}>
              Выбранные связи и связанные с ними решения будут удалены.
            </p>
          )}
          {pending.operation.action === 'export' && (
            <p className={styles.dialogHint}>
              Экспорт не создаёт новую версию. После подтверждения снимок появится в
              отдельном окне.
            </p>
          )}
          {confirmError && <p className={styles.error} role="alert">{confirmError}</p>}
        </Modal>
      )}

      {exportResult && (
        <Modal
          title="Снимок экспорта"
          busy={false}
          onClose={() => setExportResult(null)}
          actions={
            <button type="button" onClick={() => setExportResult(null)}>
              Закрыть
            </button>
          }
        >
          <p>
            Экспорт подтверждён. Версия снимка: {exportResult.version}.
            {exportResult.usedFallback && ' Сервер не вернул отдельный снимок, показано состояние сессии.'}
          </p>
          <pre aria-label="Снимок экспорта">{jsonText(exportResult.snapshot)}</pre>
        </Modal>
      )}

      {handoffWarning && (
        <Modal
          title="Вернуть итог с предупреждением"
          busy={handingOff}
          onClose={() => {
            if (!handingOff) {
              setHandoffWarning(null);
              setHandoffError(null);
            }
          }}
          actions={
            <>
              <button
                type="button"
                onClick={() => {
                  setHandoffWarning(null);
                  setHandoffError(null);
                }}
                disabled={handingOff}
              >
                Отмена
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => void performHandoff()}
                disabled={handingOff}
              >
                {handingOff ? 'Возвращаю…' : 'Всё равно вернуть'}
              </button>
            </>
          }
        >
          <p>
            У следующих утверждений нет привязанных источников. Итог можно вернуть,
            но предупреждение останется в материале:
          </p>
          <ul className={styles.unsourcedList}>
            {handoffWarning.unsourced.map((claim, index) => (
              <li key={`${index}-${claim}`}>{claim}</li>
            ))}
          </ul>
          {handoffError && <p className={styles.error} role="alert">{handoffError}</p>}
        </Modal>
      )}
    </section>
  );
}
