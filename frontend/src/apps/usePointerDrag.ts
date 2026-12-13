import { useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

/** Smallest screen movement that counts as a drag instead of a click. */
const DRAG_THRESHOLD_PX = 3;

type DragDelta = { dx: number; dy: number };

/**
 * Reads the shell's canvas zoom for an element.
 *
 * The shell sets `--canvas-scale` as an inherited custom property on the canvas
 * wrapper (see App.tsx). Reading it from a descendant gives the current zoom,
 * which converts viewport pixels into the canvas' own coordinate space.
 */
export function canvasScaleOf(element: HTMLElement | null): number {
  if (!element) return 1;
  const raw = getComputedStyle(element).getPropertyValue('--canvas-scale').trim();
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** Set/reset pointer capture without letting browsers that reject a stale id break the gesture. */
function capture(target: HTMLElement, pointerId: number, on: boolean) {
  try {
    if (on) target.setPointerCapture?.(pointerId);
    else target.releasePointerCapture?.(pointerId);
  } catch {
    // A pointer that ended between events is already released.
  }
}

/**
 * The element under a pointer-down, preferring the real press target.
 *
 * Pointer events from `setPointerCapture` are retargeted to the capture
 * element, so consumers must call this on the press itself, not on the moves.
 */
export function pressTarget(event: ReactPointerEvent<HTMLElement>): HTMLElement {
  return event.target instanceof HTMLElement ? event.target : event.currentTarget;
}

/**
 * Pointer-drag helper for canvas objects.
 *
 * Uses Pointer Events (not HTML5 drag-and-drop) so it also works inside the
 * shell's scaled canvas. Deltas are reported in raw viewport pixels; consumers
 * divide by their own measured scale (canvas zoom for the graph) or by the live
 * bounding rect (the timeline). A press that moves less than the threshold is
 * left to the element's own click handler, so a single click still selects.
 */
export function usePointerDrag({
  onStart,
  onMove,
  onEnd,
}: {
  /** Fired on press, before the pointer moves — start the previews here. */
  onStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Live raw pointer delta in viewport pixels. */
  onMove?: (delta: DragDelta) => void;
  /** Final delta only when the press became a real drag. */
  onEnd?: (delta: DragDelta, dragged: boolean) => void;
}) {
  const state = useRef<{
    startX: number;
    startY: number;
    dragging: boolean;
    pointerId: number;
  } | null>(null);

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    // Leave interactive children fully usable.
    const pressed = pressTarget(event);
    const tag = pressed.tagName;
    if (
      (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A' || tag === 'BUTTON')
      && event.currentTarget !== pressed
    ) {
      return;
    }
    state.current = {
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      pointerId: event.pointerId,
    };
    // A press on a control inside the object (a select, a small button, the
    // right-edge handle) belongs to that control: no canvas gesture starts.
    if (pressed !== event.currentTarget && pressed.closest('[data-no-drag="true"]')) {
      state.current = null;
      return;
    }
    onStart?.(event);
  }

  function deltaOf(event: ReactPointerEvent<HTMLElement>): DragDelta {
    const current = state.current;
    if (!current) return { dx: 0, dy: 0 };
    return { dx: event.clientX - current.startX, dy: event.clientY - current.startY };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const current = state.current;
    if (!current) return;
    const delta = deltaOf(event);
    if (!current.dragging) {
      if (Math.hypot(delta.dx, delta.dy) < DRAG_THRESHOLD_PX) return;
      current.dragging = true;
      capture(event.currentTarget, current.pointerId, true);
    }
    onMove?.(delta);
  }

  function finish(event: ReactPointerEvent<HTMLElement>) {
    const current = state.current;
    if (!current) return;
    const delta = deltaOf(event);
    state.current = null;
    if (current.dragging) {
      capture(event.currentTarget, current.pointerId, false);
      onEnd?.(delta, true);
    } else {
      onEnd?.({ dx: 0, dy: 0 }, false);
    }
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  };
}
