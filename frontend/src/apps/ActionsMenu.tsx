import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import styles from './actions-menu.module.css';

export type ActionsMenuItem = {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Explains what the action does, shown as a tooltip. */
  hint?: string;
  /** Renders the item with the danger colour (delete). */
  danger?: boolean;
};

type Props = {
  /** Button text; «Действия» by default. */
  label?: string;
  items: ActionsMenuItem[];
  /** Which edge of the trigger the dropdown grows from. */
  align?: 'left' | 'right';
  /** Extra nodes appended after the buttons, e.g. a counter. */
  children?: ReactNode;
};

const EDGE = 8;
const MIN_WIDTH = 190;
const MAX_WIDTH = 240;

/**
 * Secondary app controls behind one native disclosure. The primary action of
 * each screen stays a visible button; everything that is not needed on every
 * visit (export, audit, bulk edit) lives here instead of widening the toolbar.
 *
 * The dropdown is rendered as a fixed layer and clamped to the usable area of
 * the screen. Absolute positioning inside the toolbar is clipped by the app's
 * scroll container on narrow windows and in fullscreen, which left the menu
 * half-hidden behind the panel edge.
 */
export function ActionsMenu({ label = 'Действия', items, align = 'right', children }: Props) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [floating, setFloating] = useState<CSSProperties>({
    position: 'fixed',
    visibility: 'hidden',
    minWidth: 0,
  });

  const place = useCallback(() => {
    const details = detailsRef.current;
    const list = listRef.current;
    const summary = details?.querySelector('summary');
    if (!details?.open || !list || !summary) return;

    const trigger = summary.getBoundingClientRect();
    const anchor = details.closest('main')?.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // Stay inside both the viewport and the app column when one is present.
    const left = Math.max(EDGE, anchor?.left ?? EDGE);
    const right = Math.min(viewportWidth - EDGE, anchor?.right ?? viewportWidth - EDGE);
    const top = Math.max(EDGE, anchor?.top ?? EDGE);
    const bottom = Math.min(viewportHeight - EDGE, anchor?.bottom ?? viewportHeight - EDGE);

    const availableWidth = Math.max(0, right - left);
    const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, availableWidth));
    const maxHeight = Math.max(120, bottom - top);
    const height = Math.min(list.scrollHeight, maxHeight);

    const preferredLeft = align === 'left' ? trigger.left : trigger.right - width;
    const clampedLeft = Math.min(Math.max(preferredLeft, left), Math.max(left, right - width));

    let menuTop = trigger.bottom + 4;
    if (menuTop + height > bottom) menuTop = trigger.top - height - 4;
    const clampedTop = Math.min(Math.max(menuTop, top), Math.max(top, bottom - height));

    setFloating({
      position: 'fixed',
      visibility: 'visible',
      left: Math.round(clampedLeft),
      top: Math.round(clampedTop),
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
      minWidth: 0,
    });
  }, [align]);

  useEffect(() => {
    const reposition = () => {
      if (detailsRef.current?.open) place();
    };
    window.addEventListener('resize', reposition);
    // Capture scrolls from the app's internal scroll container too.
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [place]);

  function close() {
    detailsRef.current?.removeAttribute('open');
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== 'Escape' || !detailsRef.current?.open) return;
    event.preventDefault();
    close();
    detailsRef.current?.querySelector('summary')?.focus();
  }

  return (
    <details
      ref={detailsRef}
      className={styles.menu}
      onToggle={() => {
        if (detailsRef.current?.open) place();
      }}
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        // Tabbing or clicking outside the disclosure closes it, like a menu.
        if (detailsRef.current && !detailsRef.current.contains(event.relatedTarget as Node | null)) {
          close();
        }
      }}
    >
      <summary className={styles.summary} title={`${label}: экспорт, аудит и другие действия`}>
        {label}
        <span className={styles.chevron} aria-hidden="true">▾</span>
      </summary>
      <div
        ref={listRef}
        className={[styles.list, align === 'left' ? styles.listLeft : ''].filter(Boolean).join(' ')}
        role="menu"
        aria-label={label}
        style={floating}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className={item.danger ? styles.danger : undefined}
            disabled={item.disabled}
            title={item.hint}
            onClick={() => {
              close();
              // Keep focus on the visible disclosure so dialogs opened from this
              // item can return focus somewhere usable when they close.
              detailsRef.current?.querySelector('summary')?.focus();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ))}
        {children}
      </div>
    </details>
  );
}
