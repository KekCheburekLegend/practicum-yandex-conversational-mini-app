import { useState } from 'react';
import type { ConfirmationDecision } from '../api/types';
import {
  collaborationDisabled,
  collaborationStatus,
  operationName,
  type CollaborateResult,
} from './agent';
import styles from './AgentRunCard.module.css';

export type AgentRun = {
  state: 'running' | 'done' | 'failed';
  instruction: string;
  result?: CollaborateResult;
  error?: string;
};

/** Обработчик решения, который оболочка передаёт кнопкам подтверждения карточки. */
export type AgentConfirmHandler = (
  confirmationId: string,
  decision: ConfirmationDecision,
) => Promise<void> | void;

/** Обработчик массового решения по всем ожидающим подтверждениям карточки. */
export type AgentBulkConfirmHandler = (
  decision: ConfirmationDecision,
) => Promise<void> | void;

function confirmationErrorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Не удалось изменить статус подтверждения.';
}

/**
 * Один ход агента внутри единого чата ассистента: тот же поток отвечает на
 * вопросы и, если открыта сессия mini-app, выполняет операции с её состоянием.
 */
export function AgentRunCard({
  run,
  onReview,
  onDecide,
  onDecideAll,
}: {
  run: AgentRun;
  onReview?: (() => void) | null;
  onDecide?: AgentConfirmHandler | null;
  onDecideAll?: AgentBulkConfirmHandler | null;
}) {
  const [busy, setBusy] = useState<{
    id: string;
    decision: ConfirmationDecision;
    all?: boolean;
  } | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  async function handleDecision(
    confirmationId: string,
    decision: ConfirmationDecision,
  ) {
    if (!onDecide || busy) return;
    setBusy({ id: confirmationId, decision });
    setDecisionError(null);
    try {
      await onDecide(confirmationId, decision);
    } catch (error) {
      setDecisionError(confirmationErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleDecisionAll(decision: ConfirmationDecision) {
    if (!onDecideAll || busy) return;
    setBusy({ id: 'all', decision, all: true });
    setDecisionError(null);
    try {
      await onDecideAll(decision);
    } catch (error) {
      setDecisionError(confirmationErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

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
  const confirmableCount = result.pending_confirmations.filter(
    (item) => Boolean(item.confirmation_id),
  ).length;
  const showBulkDecisions = confirmableCount > 1 && Boolean(onDecideAll);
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
          {showBulkDecisions && (
            <span className={styles.bulkDecisions}>
              <button
                type="button"
                className={styles.approve}
                disabled={busy !== null}
                aria-busy={busy?.all && busy.decision === 'approve'}
                onClick={() => void handleDecisionAll('approve')}
              >
                {busy?.all && busy.decision === 'approve'
                  ? 'Подтверждаю всё…'
                  : 'Подтвердить всё'}
              </button>
              <button
                type="button"
                className={styles.reject}
                disabled={busy !== null}
                aria-busy={busy?.all && busy.decision === 'reject'}
                onClick={() => void handleDecisionAll('reject')}
              >
                {busy?.all && busy.decision === 'reject'
                  ? 'Отклоняю всё…'
                  : 'Отклонить всё'}
              </button>
            </span>
          )}
          <ul>
            {result.pending_confirmations.slice(0, 8).map((item, index) => {
              const confirmationId = item.confirmation_id ?? null;
              const busyHere = busy?.id === confirmationId && !busy.all;
              const disabled = busy !== null;
              return (
                <li key={confirmationId ?? `p-${index}`}>
                  <span className={styles.pendingText}>
                    <span>{operationName(item.operation)}</span>
                    {item.rationale && <em>{item.rationale}</em>}
                    {!confirmationId && (
                      <em>подтвердите вручную в mini-app</em>
                    )}
                  </span>
                  {confirmationId && onDecide && (
                    <span className={styles.decisions}>
                      <button
                        type="button"
                        className={styles.approve}
                        disabled={disabled}
                        aria-busy={busyHere && busy?.decision === 'approve'}
                        aria-label={`Подтвердить: ${operationName(item.operation)}`}
                        onClick={() => void handleDecision(confirmationId, 'approve')}
                      >
                        {busyHere && busy?.decision === 'approve'
                          ? 'Подтверждаю…'
                          : 'Подтвердить'}
                      </button>
                      <button
                        type="button"
                        className={styles.reject}
                        disabled={disabled}
                        aria-busy={busyHere && busy?.decision === 'reject'}
                        aria-label={`Отклонить: ${operationName(item.operation)}`}
                        onClick={() => void handleDecision(confirmationId, 'reject')}
                      >
                        {busyHere && busy?.decision === 'reject'
                          ? 'Отклоняю…'
                          : 'Отклонить'}
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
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
                {item.rationale && <em>{item.rationale}</em>}
                {item.error && <em>{item.error}</em>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.warnings.slice(0, 2).map((warning, index) => (
        <p key={`w-${index}`} className={styles.warning}>{warning}</p>
      ))}
      {decisionError && (
        <p className={styles.decisionError} role="alert">{decisionError}</p>
      )}
      {collaborationDisabled(result) && (
        <p className={styles.warning}>
          ИИ отключён или не подключён на сервере — изменения можно внести вручную.
        </p>
      )}
    </div>
  );
}
