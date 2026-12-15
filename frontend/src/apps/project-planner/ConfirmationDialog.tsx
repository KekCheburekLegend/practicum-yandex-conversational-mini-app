import type { ProjectPlannerConfirmation } from '../../api/types';
import type { FullPlannerOperation } from './plannerActions';
import { FormModal } from '../FormModal';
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
 * banner so the user can reopen it. Focus starts on the safe action.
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
  const details = confirmation.operation ?? operation;

  return (
    <FormModal
      open
      eyebrow="Confirmation Gate"
      title="Подтвердите критическую операцию"
      description={
        <>
          Сервер вернул подтверждение <code>{confirmation.id}</code>. Операция не
          изменит план, пока вы не нажмёте «Подтвердить».
        </>
      }
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onReject}
            disabled={busy}
            data-autofocus
          >
            Отклонить
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            data-variant="primary"
            onClick={onApprove}
            disabled={busy}
          >
            {busy ? 'Выполняю…' : 'Подтвердить'}
          </button>
        </>
      }
    >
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
    </FormModal>
  );
}
