'use client';

import { Button } from '@components/ui/button';
import { backdropDismissProps, useGuardedDismiss, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

interface SignOutEverywhereModalProps {
  open: boolean
  submitting: boolean
  onConfirm: () => void
  onClose: () => void
}

// Cancel takes focus a tick after open: the account menu that opened this is still unmounting and its focus trap would take it back.
export function SignOutEverywhereModal({ open, submitting, onConfirm, onClose }: SignOutEverywhereModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const requestClose = () => {
    if (!submitting) {
      onClose();
    }
  };

  useModalDismiss(open, requestClose, containerRef);
  const dismiss = useGuardedDismiss(open, requestClose);

  useEffect(() => {
    if (!open) { return; }
    const timer = setTimeout(() => { cancelRef.current?.focus(); }, 0);
    return () => { clearTimeout(timer); };
  }, [open]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      {...backdropDismissProps(dismiss)}
    >
      <div
        ref={containerRef}
        data-testid="sign-out-everywhere-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="sign-out-everywhere-title"
        aria-describedby="sign-out-everywhere-desc"
        className="w-full max-w-[440px] rounded-3 border border-stroke-2 bg-surface-1 p-5"
        onClick={e => e.stopPropagation()}
      >
        <div
          id="sign-out-everywhere-title"
          className="mb-3 flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-signal-fail"
        >
          <AlertTriangle size={13} />
          Sign out everywhere
        </div>

        <p id="sign-out-everywhere-desc" className="m-0 text-sm text-fg-1">
          You will be signed out of Bunkai on every device, and all your active personal access tokens, in every workspace, will be revoked. Any CLI, CI job or agent using them stops authenticating immediately. This cannot be undone: issue new tokens afterwards.
        </p>

        <div className="mt-4 flex items-center gap-2">
          <Button
            type="button"
            variant="danger"
            size="sm"
            data-testid="sign-out-everywhere-confirm"
            onClick={onConfirm}
            disabled={submitting}
          >
            {submitting ? 'Signing out…' : 'Sign out everywhere and revoke tokens'}
          </Button>
          <Button
            ref={cancelRef}
            type="button"
            variant="ghost"
            size="sm"
            data-testid="sign-out-everywhere-cancel"
            onClick={requestClose}
            disabled={submitting}
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
