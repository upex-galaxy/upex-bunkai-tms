'use client';

import type { ReactNode } from 'react';
import { backdropDismissProps, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { cn } from '@lib/utils';
import { useEffect, useRef } from 'react';

export const EXPLORER_INITIAL_FOCUS = {
  moveModule: '[data-testid="move-module-target"]:not(:disabled), [data-testid="move-module-cancel"]',
  deleteModule: '[data-testid="delete-module-cancel"]',
  removeStory: '[data-testid="delete-user-story-cancel"]',
  moveStory: '[data-testid="move-user-story-target"]:not(:disabled), [data-testid="move-user-story-cancel"]',
  createModule: '[data-testid="create-module-name"]',
  duplicateModule: '[data-testid="duplicate-module-name"]',
  renameModule: '[data-testid="rename-module-name"]',
  restoreModule: '[data-testid="restore-module-cancel"]',
  restoreStory: '[data-testid="restore-user-story-cancel"]',
  userStory: '[data-testid="user-story-title"]',
  manageCriteria: '[data-testid="ac-new-title"]',
  importFromJira: '[data-testid="import-jql"], [data-testid="import-cancel"], [data-testid="import-close"]',
  createEnvironment: '[data-testid="create-environment-name"]',
  renameEnvironment: '[data-testid="rename-environment-name"]',
  removeEnvironment: '[data-testid="delete-environment-cancel"]',
};

interface ExplorerOverlayProps {
  testId: string
  label: string
  panelClassName: string
  initialFocus: string
  returnFocusTo: () => HTMLElement | null
  onClose: () => void
  children: ReactNode
}

export function ExplorerOverlay({ testId, label, panelClassName, initialFocus, returnFocusTo, onClose, children }: ExplorerOverlayProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef(returnFocusTo);

  useModalDismiss(true, onClose, panelRef);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>(initialFocus)?.focus();
    // The explorer menu is already gone when this mounts, so the caller names the row focus goes back to.
    const back = returnFocusRef.current;
    return () => {
      const row = back();
      if (row?.isConnected) { row.focus({ preventScroll: true }); }
    };
  }, [initialFocus]);

  return (
    <div
      data-testid={testId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      {...backdropDismissProps(onClose)}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={cn('w-full', panelClassName)}
        onClick={e => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
