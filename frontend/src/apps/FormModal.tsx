import { useEffect, useId, useRef, type ReactNode } from 'react';
import styles from './form-modal.module.css';

type FormModalProps = {
  open: boolean;
  /** Heading of the dialog, e.g. «Новая задача». */
  title: string;
  /** Small uppercase line above the title, e.g. the app name. */
  eyebrow?: string;
  /** One short sentence that explains what the form changes. */
  description?: ReactNode;
  /** Blocks closing while the app is saving. */
  busy?: boolean;
  /** Error returned by the last save; shown above the form fields. */
  error?: string | null;
  /** Wider dialog for tables and long forms. */
  size?: 'default' | 'wide';
  /** Test/debug hook naming the form inside, e.g. `data-panel="claim"`. */
  panel?: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional action row (confirmation buttons, «Закрыть»). */
  footer?: ReactNode;
};

const FOCUSABLE = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Open dialogs, innermost last. Only the top dialog reacts to Escape/Tab, so a
 * confirmation opened above an edit form never closes both at once.
 */
const dialogStack: symbol[] = [];

/**
 * Accessible dialog for every edit form.
 *
 * One shared primitive keeps the behaviour identical across the three apps:
 * focus moves into the dialog, Tab cycles inside it, Escape and a click on the
 * backdrop close it, and focus returns to the button that opened it. A form
 * saved by the app closes itself through `open={false}`.
 */
export function FormModal({
  open,
  title,
  eyebrow,
  description,
  busy = false,
  error = null,
  size = 'default',
  panel,
  onClose,
  children,
  footer,
}: FormModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const dialogId = useRef(Symbol('dialog'));

  useEffect(() => {
    if (!open) return undefined;
    const id = dialogId.current;
    dialogStack.push(id);
    // Remember the opener before showing the overlay: a dialog must return
    // focus to the button that opened it.
    previousFocus.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    // A manual popover is promoted to the browser's top layer. The fullscreen
    // canvas is itself a popover, and a plain fixed overlay would be painted
    // behind it — buttons would open an invisible form.
    const backdrop = backdropRef.current;
    let nativePopover = false;
    if (backdrop && typeof backdrop.showPopover === 'function' && backdrop.isConnected) {
      try {
        backdrop.showPopover();
        nativePopover = true;
      } catch {
        // Already open (e.g. a StrictMode double effect) or not connected.
      }
    }
    // Without the Popover API (jsdom, older engines) the UA still hides a
    // `[popover]` element; show the overlay directly so focus works.
    if (backdrop && !nativePopover) backdrop.style.display = 'grid';
    const preferred = dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]');
    const field = dialogRef.current?.querySelector<HTMLElement>(
      'input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
    );
    const first = preferred ?? field ?? dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      const index = dialogStack.lastIndexOf(id);
      if (index >= 0) dialogStack.splice(index, 1);
      try {
        backdrop?.hidePopover?.();
      } catch {
        // Already closed.
      }
      backdrop?.style.removeProperty('display');
      previousFocus.current?.focus();
      previousFocus.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(event: KeyboardEvent) {
      // A dialog opened on top (e.g. confirmation) owns the keyboard.
      if (dialogStack[dialogStack.length - 1] !== dialogId.current) return;
      if (event.key === 'Escape') {
        if (busy) return;
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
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
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose, open]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className={styles.backdrop}
      popover="manual"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        data-size={size}
        data-panel={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            {eyebrow && <span className={styles.eyebrow}>{eyebrow}</span>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            type="button"
            className={styles.close}
            onClick={onClose}
            disabled={busy}
            aria-label="Закрыть окно"
          >
            Закрыть
          </button>
        </header>
        {description && <p className={styles.description}>{description}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.body}>{children}</div>
        {footer && <div className={styles.actions}>{footer}</div>}
      </div>
    </div>
  );
}
