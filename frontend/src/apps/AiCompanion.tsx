import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  collaborateWithAgent,
  getDataExplorerSession,
  getProjectPlannerSession,
  getResearchBoardSession,
} from '../api';
import type { AppId } from '../api/types';
import {
  collaborationDisabled,
  collaborationStatus,
  type CollaborateResult,
} from './agent';
import styles from './companion.module.css';

type Props = {
  open: boolean;
  onClose: () => void;
  /** Docked mode: hide in narrow windows (the canvas matters more). */
  compact: boolean;
  appId: AppId;
  appName: string;
  /** Name of the current canvas view ("Timeline", "Data grid", …). */
  viewName: string;
  conversationTitle: string;
  session: { session_id: string; state_version: number } | null;
  /** Presentation telemetry the app reported to the shell (conflicts, metrics). */
  status:
    | {
        conflicts?: number;
        synthesis?: number;
        metrics: Array<{ label: string; value: string }>;
      }
    | null;
  onOpenChat: () => void;
  /**
   * Opens the mini-app's own confirmation dialog for an operation the agent
   * left pending. `null` means the shell has no dialog for this app, so the
   * task card only points at the chat.
   */
  onReview?: (() => void) | null;
};

type TaskEntry = {
  id: number;
  instruction: string;
  state: 'running' | 'done' | 'failed';
  result?: CollaborateResult;
  error?: string;
};

const SUGGESTIONS: Record<AppId, string[]> = {
  'project-planner': [
    'Что на критическом пути и влезаем ли в дедлайн?',
    'Сократи общую длительность плана, если возможно',
    'Найди перегруженных исполнителей',
  ],
  'research-board': [
    'Какие утверждения без источников?',
    'Помоги снять открытое противоречие',
    'Чем можно усилить доказательства?',
  ],
  'data-explorer': [
    'Какие фильтры покажут аномалии?',
    'Сделай срез по выручке и группам',
    'Проверь конфигурацию и предложи What-If',
  ],
};

let nextTaskId = 1;

/**
 * Persistent AI companion for the active mini-app.
 *
 * It is bound to exactly the session on the canvas (id and version are read
 * live from the shell), so "что сделать?" never touches another session. Every
 * task goes to `POST /api/v1/agents/collaborate`; safe operations are applied by
 * the server and appear here as a diff of what changed, critical ones wait for
 * the confirmation gate the mini-app already renders.
 */
export function AiCompanion({
  open,
  onClose,
  compact,
  appId,
  appName,
  viewName,
  conversationTitle,
  session,
  status,
  onOpenChat,
  onReview = null,
}: Props) {
  const [draft, setDraft] = useState('');
  const [tasks, setTasks] = useState<TaskEntry[]>([]);
  const [version, setVersion] = useState(session?.state_version ?? 0);
  const listRef = useRef<HTMLDivElement>(null);
  const running = tasks.some((task) => task.state === 'running');

  useEffect(() => {
    setVersion(session?.state_version ?? 0);
  }, [session?.state_version, session?.session_id]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [tasks.length]);

  /** Re-reads the canvas session version so a task always sees fresh state. */
  async function currentVersion(): Promise<number> {
    if (!session) return 0;
    try {
      if (appId === 'project-planner') {
        const view = await getProjectPlannerSession(session.session_id);
        return view.state.state_version;
      }
      if (appId === 'research-board') {
        const view = await getResearchBoardSession(session.session_id);
        return view.state.state_version;
      }
      const view = await getDataExplorerSession(session.session_id);
      return view.state.state_version;
    } catch {
      return session.state_version;
    }
  }

  async function run(instruction: string) {
    if (!session || running) return;
    const id = nextTaskId++;
    setTasks((current) => [...current, { id, instruction, state: 'running' }]);
    setDraft('');
    try {
      const freshVersion = await currentVersion();
      const result = await collaborateWithAgent({
        app_id: appId,
        session_id: session.session_id,
        expected_version: freshVersion,
        user_instruction: instruction,
        auto_apply_safe: true,
      });
      setVersion(result.state_version);
      setTasks((current) => current.map((task) => (
        task.id === id ? { ...task, state: 'done' as const, result } : task
      )));
    } catch (error) {
      const message = error instanceof ApiError
        ? `HTTP ${error.status}: ${error.message}`
        : error instanceof Error ? error.message : 'Не удалось связаться с агентом.';
      setTasks((current) => current.map((task) => (
        task.id === id ? { ...task, state: 'failed' as const, error: message } : task
      )));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || running || !session) return;
    void run(trimmed);
  }

  if (!open) return null;

  return (
    <aside
      className={styles.companion}
      data-compact={compact ? 'true' : undefined}
      aria-label={`ИИ-компаньон · ${appName}`}
    >
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <span className={styles.eyebrow}>Компаньон</span>
          <strong>{appName}</strong>
        </div>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          aria-label="Скрыть компаньона"
          title="Скрыть панель"
        >
          ×
        </button>
      </header>

      <dl className={styles.contextGrid}>
        <div>
          <dt>Канвас</dt>
          <dd>{viewName}</dd>
        </div>
        <div>
          <dt>Сессия</dt>
          <dd>
            {session ? `${session.session_id.slice(0, 8)} · v${version}` : 'нет'}
          </dd>
        </div>
        {typeof status?.conflicts === 'number' && (
          <div data-tone={status.conflicts > 0 ? 'danger' : 'success'}>
            <dt>Конфликты</dt>
            <dd>{status.conflicts}</dd>
          </div>
        )}
        {typeof status?.synthesis === 'number' && (
          <div data-tone="accent">
            <dt>Синтез</dt>
            <dd>{Math.round(status.synthesis)}%</dd>
          </div>
        )}
        {status?.metrics.slice(0, 2).map((metric) => (
          <div key={metric.label}>
            <dt>{metric.label}</dt>
            <dd>{metric.value}</dd>
          </div>
        ))}
      </dl>

      <p className={styles.dialogLine} title={conversationTitle}>
        {conversationTitle}
      </p>

      <div ref={listRef} className={styles.taskList}>
        {tasks.length === 0 && (
          <div className={styles.intro}>
            <p>
              Опишите задачу — агент выполнит её в этой сессии
              ({session ? `v${version}` : 'сессии нет'}). Безопасные изменения
              применит сам и покажет, что поменял.
            </p>
            <div className={styles.suggestions}>
              {SUGGESTIONS[appId].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={!session || running}
                  onClick={() => void run(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {tasks.map((task) => (
          <TaskCard key={task.id} task={task} onReview={onReview} />
        ))}
      </div>

      <form className={styles.composer} onSubmit={submit}>
        <label className={styles.composerLabel} htmlFor="companion-prompt">
          Задача агенту
        </label>
        <textarea
          id="companion-prompt"
          value={draft}
          rows={2}
          maxLength={4000}
          placeholder={session ? 'Что сделать в mini-app?' : 'Сначала запустите сессию mini-app'}
          disabled={!session || running}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void run(draft.trim());
            }
          }}
        />
        <div className={styles.composerRow}>
          <button
            type="submit"
            className={styles.send}
            disabled={!session || running || draft.trim().length === 0}
          >
            {running ? 'Агент работает…' : 'Поручить'}
          </button>
          <button type="button" className={styles.ghost} onClick={onOpenChat} title="Открыть чат этого диалога">
            Весь чат
          </button>
        </div>
      </form>
    </aside>
  );
}

function TaskCard({ task, onReview }: { task: TaskEntry; onReview: (() => void) | null }) {
  if (task.state === 'running') {
    return (
      <article className={styles.task} data-state="running">
        <p className={styles.taskInstruction}>{task.instruction}</p>
        <p className={styles.running}>Агент читает сессию и готовит операции…</p>
      </article>
    );
  }
  if (task.state === 'failed') {
    return (
      <article className={styles.task} data-state="failed">
        <p className={styles.taskInstruction}>{task.instruction}</p>
        <p className={styles.failure} role="alert">{task.error}</p>
      </article>
    );
  }

  const result = task.result as CollaborateResult;
  const changed = result.applied_operations.length > 0;
  return (
    <article className={styles.task} data-state={changed ? 'changed' : 'done'}>
      <p className={styles.taskInstruction}>{task.instruction}</p>
      <p className={styles.answer}>{result.reply_text.trim() || 'Агент не вернул текст.'}</p>
      <p className={styles.statusLine}>{collaborationStatus(result)}</p>

      {changed && (
        <div className={styles.diff}>
          <span className={styles.diffHead}>Применено · {result.applied_operations.length}</span>
          <ul>
            {result.applied_operations.slice(0, 8).map((item, index) => (
              <li key={`a-${index}`}>
                <span className={styles.diffAction}>{operationName(item.operation)}</span>
                {item.rationale && <span className={styles.diffNote}>{item.rationale}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.pending_confirmations.length > 0 && (
        <div className={styles.diff} data-tone="warning">
          <span className={styles.diffHead}>
            Ждёт подтверждения · {result.pending_confirmations.length}
          </span>
          <ul>
            {result.pending_confirmations.slice(0, 8).map((item, index) => (
              <li key={`p-${index}`}>
                <span className={styles.diffAction}>{operationName(item.operation)}</span>
                {item.rationale && <span className={styles.diffNote}>{item.rationale}</span>}
              </li>
            ))}
          </ul>
          <p className={styles.diffHint}>
            {onReview
              ? 'Мини-приложение ждёт вашего решения — проверьте изменение и подтвердите.'
              : 'Подтверждение — в диалоге мини-приложения.'}
          </p>
          {onReview && (
            <button type="button" className={styles.review} onClick={onReview}>
              Проверить в mini-app
            </button>
          )}
        </div>
      )}
      {result.proposed_operations.length > 0 && (
        <div className={styles.diff} data-tone="muted">
          <span className={styles.diffHead}>
            Предложено · {result.proposed_operations.length}
          </span>
          <ul>
            {result.proposed_operations.slice(0, 8).map((item, index) => (
              <li key={`s-${index}`}>
                <span className={styles.diffAction}>{operationName(item.operation)}</span>
                {item.rationale && <span className={styles.diffNote}>{item.rationale}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.rejected_operations.length > 0 && (
        <div className={styles.diff} data-tone="danger">
          <span className={styles.diffHead}>
            Отклонено · {result.rejected_operations.length}
          </span>
          <ul>
            {result.rejected_operations.slice(0, 5).map((item, index) => (
              <li key={`r-${index}`}>
                <span className={styles.diffAction}>{operationName(item.operation)}</span>
                {item.error && <span className={styles.diffNote}>{item.error}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.warnings.slice(0, 2).map((warning, index) => (
        <p key={`w-${index}`} className={styles.warning}>{warning}</p>
      ))}
      {collaborationDisabled(result) && (
        <p className={styles.warning}>
          ИИ отключён или не подключён на сервере — измените настройки агента.
        </p>
      )}
    </article>
  );
}

/** A one-line name for an operation the agent sent back. */
function operationName(operation: unknown): string {
  if (operation && typeof operation === 'object' && 'action' in operation) {
    const action = (operation as { action?: unknown }).action;
    if (typeof action === 'string') return ACTION_LABELS[action] ?? action;
  }
  return 'операция';
}

const ACTION_LABELS: Record<string, string> = {
  add_task: 'добавлена задача',
  update_task: 'обновлена задача',
  delete_task: 'удалена задача',
  add_dependency: 'добавлена связь',
  remove_dependency: 'удалена связь',
  set_deadline: 'изменён дедлайн',
  bulk_shift_durations: 'массовый сдвиг',
  add_claim: 'добавлено утверждение',
  add_source: 'добавлен источник',
  add_evidence: 'добавлено доказательство',
  add_link: 'добавлена связь',
  set_resolution: 'решено противоречие',
  delete_claim: 'удалено утверждение',
  bulk_delete_links: 'удалены связи',
  set_filter: 'добавлен фильтр',
  set_group_by: 'изменена группировка',
  set_what_if: 'изменён What-If',
  reset_configuration: 'сброшена конфигурация',
  export: 'экспорт',
};
