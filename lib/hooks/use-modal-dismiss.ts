'use client';

import type { MouseEvent, PointerEvent, RefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';

const SECOND_ACTIVATION_MS = 500;

// Shared Escape-to-close + return-focus-to-trigger + Tab focus-trap behavior
// for hand-built modals (BK-88 Technical Decision 7). `RunnerView.tsx`'s
// existing overlay convention (fixed inset-0 + role="dialog"/"alertdialog" +
// click-outside) only closes via explicit clicks -- this hook is the
// deliberate, narrow addition on top of that baseline, warranted here because
// `RevokeTokenModal` (and Slice B's `IssueTokenModal`, which reveals a
// security-sensitive secret) should not be dismissible by accident without an
// explicit choice, and a keyboard user must not be able to Tab past the
// overlay into the page content behind it.
// Mirrors the mockup's `openOverlay`/`closeOverlay`/`trapFocus` handling
// (settings-tokens.html).
export function useModalDismiss(open: boolean, onClose: () => void, containerRef: RefObject<HTMLElement | null>): void {
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      const active = document.activeElement as HTMLElement | null;
      if (!containerRef.current?.contains(active)) { triggerRef.current = active; }
      return;
    }
    triggerRef.current?.focus();
    triggerRef.current = null;
  }, [open, containerRef]);

  useEffect(() => () => {
    // A dialog its parent unmounts while open never sees open=false; give focus back unless the parent already moved it.
    const trigger = triggerRef.current;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (trigger?.isConnected && lost) { trigger.focus({ preventScroll: true }); }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      // Mirrors the mockup's `trapFocus()`: same focusable-element query and
      // the same `offsetParent !== null` visibility filter (excludes
      // display:none / detached elements), wrapping Tab/Shift+Tab between
      // the first and last focusable element inside the modal.
      const focusable = container.querySelectorAll<HTMLElement>(
        'input:not([hidden]), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href]',
      );
      const visible = Array.from(focusable).filter(el => el.offsetParent !== null);
      if (visible.length === 0) {
        return;
      }
      const first = visible[0];
      const last = visible[visible.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
      else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose, containerRef]);
}

// The second click of a double click on the opener lands on the backdrop, and a second Enter on the Cancel focused on open (BK-3093).
export function useGuardedDismiss(open: boolean, onDismiss: () => void): () => void {
  const openedAtRef = useRef(Number.POSITIVE_INFINITY);

  useEffect(() => {
    openedAtRef.current = open ? performance.now() : Number.POSITIVE_INFINITY;
  }, [open]);

  return useCallback(() => {
    if (performance.now() - openedAtRef.current >= SECOND_ACTIVATION_MS) { onDismiss(); }
  }, [onDismiss]);
}

type Press = 'backdrop' | 'panel';

const presses = new WeakMap<EventTarget, { down?: Press, up?: Press }>();

function pressOf(event: PointerEvent<HTMLElement>): Press {
  return event.target === event.currentTarget ? 'backdrop' : 'panel';
}

// A backdrop closes its dialog only when the press and the release both land on the backdrop itself (BK-3104). A drag that starts in the panel and ends on the backdrop, or the other way round, makes the browser fire the click on their common ancestor, which is the backdrop. Spread the result on the backdrop element; it holds no hook state, so it is safe after an early return.
export function backdropDismissProps(onDismiss: () => void) {
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      presses.set(event.currentTarget, { down: pressOf(event) });
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const press = presses.get(event.currentTarget) ?? {};
      press.up = pressOf(event);
      presses.set(event.currentTarget, press);
    },
    onClick(event: MouseEvent<HTMLElement>) {
      const press = presses.get(event.currentTarget);
      presses.delete(event.currentTarget);
      if (event.target === event.currentTarget && press?.down !== 'panel' && press?.up !== 'panel') { onDismiss(); }
    },
  };
}
