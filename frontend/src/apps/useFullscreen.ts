import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Expands a canvas into the top layer with the Popover API. This works inside
 * embedded webviews where native fullscreen permission can be refused, and the
 * browser closes it on Escape for us.
 */
export function useFullscreen<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    function sync(event: Event) {
      setIsFullscreen((event as Event & { newState?: string }).newState === 'open');
    }
    element.addEventListener('toggle', sync);
    return () => element.removeEventListener('toggle', sync);
  }, []);

  const toggle = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    try {
      if (element.matches(':popover-open')) element.hidePopover();
      else element.showPopover();
    } catch {
      // Engines without Popover support keep the inline canvas.
    }
  }, []);

  return { ref, isFullscreen, toggle };
}
