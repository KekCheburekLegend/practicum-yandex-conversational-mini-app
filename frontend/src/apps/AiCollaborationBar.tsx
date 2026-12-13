import { useId, useState, type FormEvent } from 'react';
import { collaborationStatus } from './agent';
import type { CollaborateResult } from './agent';
import styles from './apps.module.css';

type Props = {
  appName: string;
  /** Runs one cooperation step; the host owns the session and its error handling. */
  onCollaborate: (instruction: string) => Promise<CollaborateResult>;
  /** Disables the controls while the mini-app itself is busy. */
  disabled?: boolean;
  placeholder: string;
};

/**
 * "Work together with AI" strip.
 *
 * The instruction is sent to the cooperation endpoint; the mini-app decides how
 * to react to applied changes (reload, status line) while this component shows
 * the answer, pending confirmations and rejected proposals.
 */
export function AiCollaborationBar({ appName, onCollaborate, disabled, placeholder }: Props) {
  const inputId = useId();
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CollaborateResult | null>(null);

  const blocked = disabled || busy;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = instruction.trim();
    if (!trimmed || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const response = await onCollaborate(trimmed);
      setResult(response);
      setInstruction('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось получить ответ агента.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.ai} aria-label={`Работа вместе с ИИ · ${appName}`}>
      <form className={styles.aiForm} onSubmit={submit}>
        <label className={styles.aiLabel} htmlFor={inputId}>С ИИ</label>
        <input
          id={inputId}
          value={instruction}
          placeholder={placeholder}
          maxLength={4000}
          disabled={blocked}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <button type="submit" disabled={blocked || instruction.trim().length === 0}>
          {busy ? 'Агент думает…' : 'Обсудить'}
        </button>
      </form>

      {result && (
        <div className={styles.aiCard}>
          <div className={styles.aiCardHeader}>
            <strong>Ответ агента</strong>
            <span>{collaborationStatus(result)}</span>
          </div>
          <p>{result.reply_text.trim() || 'Агент не вернул текст.'}</p>
          {result.applied_operations.length > 0 && (
            <ul>
              {result.applied_operations.slice(0, 5).map((item, index) => (
                <li key={`applied-${index}`}>
                  применено: {item.rationale || 'операция без пояснения'}
                </li>
              ))}
            </ul>
          )}
          {result.pending_confirmations.length > 0 && (
            <ul>
              {result.pending_confirmations.slice(0, 5).map((item, index) => (
                <li key={`pending-${index}`}>
                  ждёт подтверждения: {item.rationale || 'критическая операция'}
                </li>
              ))}
            </ul>
          )}
          {result.rejected_operations.length > 0 && (
            <ul>
              {result.rejected_operations.slice(0, 5).map((item, index) => (
                <li key={`rejected-${index}`}>отклонено: {item.error || 'неизвестная причина'}</li>
              ))}
            </ul>
          )}
          {result.warnings.length > 0 && (
            <ul>
              {result.warnings.slice(0, 3).map((warning, index) => (
                <li key={`warn-${index}`}>{warning}</li>
              ))}
            </ul>
          )}
          <div className={styles.aiCardActions}>
            <button type="button" className={styles.aiSecondary} onClick={() => setResult(null)}>
              Скрыть
            </button>
          </div>
        </div>
      )}

      {error && <p className={styles.aiHint} role="alert">{error}</p>}
      {!result && !error && (
        <p className={styles.aiHint}>
          Агент применяет безопасные изменения сам, а критические показывает для
          подтверждения — решаете вы, в обычном диалоге мини-приложения.
        </p>
      )}
    </section>
  );
}
