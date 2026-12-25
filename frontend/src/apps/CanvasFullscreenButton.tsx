import { StudioIcon } from '../StudioIcon';
import styles from './canvas-fullscreen.module.css';

/** Renders the canvas fullscreen toggle used by both graph views. */
export function CanvasFullscreenButton({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.button}
      aria-pressed={active}
      onClick={onToggle}
      title={active ? 'Выйти из полноэкранного режима' : 'Развернуть на весь экран'}
    >
      <StudioIcon name={active ? 'fullscreen-exit' : 'fullscreen'} />
      {active ? 'Свернуть' : 'На весь экран'}
    </button>
  );
}
