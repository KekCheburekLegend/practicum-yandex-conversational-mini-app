import { collaborationDisabled, collaborationStatus, operationName, type CollaborateResult } from './agent';
import styles from './AgentRunCard.module.css';

export type AgentRun = {
  state: 'running' | 'done' | 'failed';
  instruction: string;
  result?: CollaborateResult;
  error?: string;
};

/**
 * One agent turn inside the unified assistant chat. It keeps the chat as the
 * single AI surface: the same thread answers questions and, when a mini-app
 * session is open, runs concrete operations against it.
 */
export function AgentRunCard({
  run,
  onReview,
}: {
  run: AgentRun;
  onReview?: (() => void) | null;
}) {
  if (run.state === 'running') {
    return (
      <div className={styles.card} data-state="running">
        <p className={styles.running}>Агент читает сессию и готовит операции…</p>
      </div>
    );
  }

  if (run.state === 'failed') {
    return (
      <div className={styles.card} data-state="failed">
        <p className={styles.failure} role="alert">{run.error ?? 'Агент не ответил.'}</p>
      </div>
    );
  }

  const result = run.result;
  if (!result) {
    return (
      <div className={styles.card} data-state="failed">
        <p className={styles.failure} role="alert">Агент вернул пустой ответ.</p>
      </div>
    );
  }

  const changed = result.applied_operations.length > 0;
  return (
    <div className={styles.card} data-state={changed ? 'changed' : 'done'}>
      <p className={styles.answer}>{result.reply_text.trim() || 'Агент не вернул текст.'}</p>
      <p className={styles.statusLine}>{collaborationStatus(result)}</p>

      {changed && (
        <div className={styles.diff}>
          <span className={styles.diffHead}>Применено · {result.applied_operations.length}</span>
          <ul>
            {result.applied_operations.slice(0, 8).map((item, index) => (
              <li key={`a-${index}`}>
                <span>{operationName(item.operation)}</span>
                {item.rationale && <em>{item.rationale}</em>}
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
                <span>{operationName(item.operation)}</span>
                {item.rationale && <em>{item.rationale}</em>}
              </li>
            ))}
          </ul>
          {onReview && (
            <button type="button" className={styles.review} onClick={onReview}>
              Проверить в mini-app
            </button>
          )}
        </div>
      )}

      {result.proposed_operations.length > 0 && (
        <div className={styles.diff} data-tone="muted">
          <span className={styles.diffHead}>Предложено · {result.proposed_operations.length}</span>
          <ul>
            {result.proposed_operations.slice(0, 8).map((item, index) => (
              <li key={`s-${index}`}>
                <span>{operationName(item.operation)}</span>
                {item.rationale && <em>{item.rationale}</em>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.rejected_operations.length > 0 && (
        <div className={styles.diff} data-tone="danger">
          <span className={styles.diffHead}>Отклонено · {result.rejected_operations.length}</span>
          <ul>
            {result.rejected_operations.slice(0, 5).map((item, index) => (
              <li key={`r-${index}`}>
                <span>{operationName(item.operation)}</span>
                {item.error && <em>{item.error}</em>}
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
          ИИ отключён или не подключён на сервере — изменения можно внести вручную.
        </p>
      )}
    </div>
  );
}
