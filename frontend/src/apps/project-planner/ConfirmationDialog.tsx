import { useEffect, useId, useRef } from 'react';
import type { ProjectPlannerConfirmation } from '../../api/types';
import type { FullPlannerOperation } from './plannerActions';
import styles from './project-planner.module.css';

type Props = {
  confirmation: ProjectPlannerConfirmation;
  operation: FullPlannerOperation;
  busy: boolean;
  error: string | null;
  onApprove: () => void;
  onReject: () => void;
  onClose: () => void;
};

/**
 * Accessible confirmation gate for delete/bulk-shift/export. Escape dismisses
 * the dialog without deciding; the pending confirmation stays available in a
 * banner so the user can reopen it.
 */
export function ConfirmationDialog({
  confirmation,
  operation,
  busy,
  error,
  onApprove,
  onReject,
  onClose,
}: Props) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);
  const details = confirmation.operation ?? operation;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    rejectRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div
      className={styles.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <div className={styles.dialogHeader}>
          <div>
            <span className={styles.eyebrow}>Confirmation Gate</span>
            <h2 id={titleId}>Подтвердите критическую операцию</h2>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Закрыть подтверждение"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p id={descriptionId} className={styles.dialogLead}>
          Сервер вернул подтверждение <code>{confirmation.id}</code>. Операция не
          изменит план, пока вы не нажмёте «Подтвердить».
        </p>

        <dl className={styles.confirmationMeta}>
          <div>
            <dt>Действие</dt>
            <dd>{operation.action}</dd>
          </div>
          <div>
            <dt>Ожидаемая версия</dt>
            <dd>{confirmation.expected_version ?? '—'}</dd>
          </div>
          <div>
            <dt>Статус</dt>
            <dd>{confirmation.status ?? 'pending'}</dd>
          </div>
        </dl>

        <pre className={styles.json} aria-label="Детали операции">
          {JSON.stringify(details, null, 2)}
        </pre>

        {error && <p className={styles.dialogError} role="alert">{error}</p>}

        <div className={styles.dialogActions}>
          <button
            ref={rejectRef}
            type="button"
            className={styles.secondaryButton}
            onClick={onReject}
            disabled={busy}
          >
            Отклонить
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onApprove}
            disabled={busy}
          >
            {busy ? 'Выполняю…' : 'Подтвердить'}
          </button>
        </div>
      </div>
    </div>
  );
}
