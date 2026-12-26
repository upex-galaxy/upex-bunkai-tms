'use client';

import { Button } from '@components/ui/button';
import { archiveBug, restoreBug } from '@lib/bugs/archive-client';
import {
  BUG_ARCHIVE_EFFECT_COPY,
  BUG_ARCHIVE_FAILURE_COPY,
  BUG_ARCHIVE_REVERSIBLE_COPY,
  BUG_ARCHIVED_BANNER_COPY,
  BUG_ARCHIVED_BANNER_DETAIL_COPY,
  BUG_RESTORE_FAILURE_COPY,
  bugArchivedByCopy,
  bugArchivedToast,
  bugRestoredToast,
} from '@lib/bugs/archive-copy';
import { backdropDismissProps, useGuardedDismiss, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { Archive, ArchiveRestore, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface BugArchiveSubject {
  id: string
  title: string
}

let pendingBannerFocus = false;

export function BugArchiveButton({ bug }: { bug: BugArchiveSubject }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" data-testid="bug-detail-archive" onClick={() => setOpen(true)} title="Archive this defect">
        <Archive size={12} aria-hidden />
        Archive
      </Button>
      {open && <ArchiveBugOverlay bug={bug} onClose={() => setOpen(false)} />}
    </>
  );
}

interface ArchiveBugDialogProps {
  bug: BugArchiveSubject
  onArchived: () => void
  onCancel: () => void
  onSubmittingChange?: (submitting: boolean) => void
}

export function ArchiveBugDialog({ bug, onArchived, onCancel, onSubmittingChange }: ArchiveBugDialogProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onConfirm = async () => {
    setSubmitting(true);
    onSubmittingChange?.(true);
    setError(null);
    const result = await archiveBug(bug.id);
    if (!result.ok) {
      setError(result.errorMessage);
      setSubmitting(false);
      onSubmittingChange?.(false);
      return;
    }
    pendingBannerFocus = true;
    toast.success(bugArchivedToast(bug.title, result.changed));
    onArchived();
    router.refresh();
  };

  return (
    <div
      data-testid="archive-bug-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="archive-bug-dialog-heading"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div id="archive-bug-dialog-heading" className="mb-3 font-mono text-xs font-semibold uppercase tracking-widest text-fg-2">
        Archive defect
      </div>
      <p className="m-0 mb-3 break-words text-sm text-fg-1">
        Archive
        {' '}
        <span className="font-semibold text-fg-0">{bug.title}</span>
        ?
        {' '}
        {BUG_ARCHIVE_REVERSIBLE_COPY}
      </p>
      <p data-testid="archive-bug-effect" className="m-0 mb-4 text-xs text-fg-2">{BUG_ARCHIVE_EFFECT_COPY}</p>

      {error && (
        <div role="alert" className="mb-3 text-xs text-signal-fail" data-testid="archive-bug-error">
          <p className="m-0 font-semibold">{BUG_ARCHIVE_FAILURE_COPY}</p>
          <p className="m-0 mt-0.5 font-mono text-fg-3">{error}</p>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button type="button" data-testid="archive-bug-confirm" variant="primary" size="sm" onClick={() => { void onConfirm(); }} disabled={submitting}>
          {error && !submitting ? <RefreshCw size={13} aria-hidden /> : <Archive size={13} aria-hidden />}
          {submitting ? 'Archiving…' : error ? 'Retry archive' : 'Archive defect'}
        </Button>
        <Button type="button" data-testid="archive-bug-cancel" variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function ArchiveBugOverlay({ bug, onClose }: { bug: BugArchiveSubject, onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const requestClose = useCallback(() => {
    if (!submittingRef.current) { onClose(); }
  }, [onClose]);

  useModalDismiss(true, requestClose, panelRef);
  const clickOutside = useGuardedDismiss(true, requestClose);
  const cancel = useGuardedDismiss(true, onClose);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.querySelector<HTMLElement>('[data-testid="archive-bug-cancel"]')?.focus();
    return () => {
      if (opener?.isConnected) { opener.focus(); }
    };
  }, []);

  return (
    <div
      data-testid="archive-bug-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      {...backdropDismissProps(clickOutside)}
    >
      <div ref={panelRef} className="w-full max-w-[420px]" onClick={e => e.stopPropagation()}>
        <ArchiveBugDialog
          bug={bug}
          onArchived={onClose}
          onCancel={cancel}
          onSubmittingChange={(submitting) => { submittingRef.current = submitting; }}
        />
      </div>
    </div>
  );
}

function useRestoreBug(bug: BugArchiveSubject, onRestored?: () => void) {
  const router = useRouter();
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const restore = async () => {
    setRestoring(true);
    setFailure(null);
    const result = await restoreBug(bug.id);
    setRestoring(false);
    if (!result.ok) {
      setFailure(result.errorMessage);
      return;
    }
    toast.success(bugRestoredToast(bug.title, result));
    onRestored?.();
    router.refresh();
  };

  return { restoring, failure, restore };
}

interface BugArchivedBannerProps {
  bug: BugArchiveSubject
  archivedAt: string
  archiverEmail: string | null
  canRestore: boolean
}

export function BugArchivedBanner({ bug, archivedAt, archiverEmail, canRestore }: BugArchivedBannerProps) {
  const bannerRef = useRef<HTMLDivElement>(null);
  const { restoring, failure, restore } = useRestoreBug(bug);

  useEffect(() => {
    if (!pendingBannerFocus) { return; }
    pendingBannerFocus = false;
    bannerRef.current?.focus();
  }, []);

  return (
    <div
      ref={bannerRef}
      role="status"
      tabIndex={-1}
      data-testid="bug-archived-banner"
      className="flex items-start gap-2 rounded-3 border border-stroke-2 bg-surface-2 px-4 py-2.5 text-sm text-fg-1"
    >
      <Archive size={14} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="m-0 font-semibold text-fg-0">{BUG_ARCHIVED_BANNER_COPY}</p>
        <p className="m-0 text-xs text-fg-2" data-testid="bug-archived-banner-detail">
          {`${BUG_ARCHIVED_BANNER_DETAIL_COPY} ${bugArchivedByCopy(archiverEmail, archivedAt)}`}
        </p>
        {failure !== null && (
          <p role="alert" data-testid="bug-detail-restore-error" className="m-0 mt-1 text-xs text-signal-fail">
            <span className="font-semibold">{BUG_RESTORE_FAILURE_COPY}</span>
            {' '}
            <span className="font-mono text-fg-3">{failure}</span>
          </p>
        )}
      </div>
      {canRestore && (
        <Button size="sm" variant="primary" data-testid="bug-detail-restore" onClick={() => { void restore(); }} disabled={restoring}>
          {failure !== null && !restoring ? <RefreshCw size={11} aria-hidden /> : <ArchiveRestore size={11} aria-hidden />}
          {restoring ? 'Restoring…' : failure !== null ? 'Retry restore' : 'Restore'}
        </Button>
      )}
    </div>
  );
}

export function BugRowRestore({ bug, onRestored }: { bug: BugArchiveSubject, onRestored: () => void }) {
  const { restoring, failure, restore } = useRestoreBug(bug, onRestored);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        data-testid={`workspace-bugs-restore-${bug.id}`}
        aria-label={`${restoring ? 'Restoring' : failure !== null ? 'Retry restoring' : 'Restore'} ${bug.title}`}
        disabled={restoring}
        onClick={() => { void restore(); }}
      >
        {failure !== null && !restoring ? <RefreshCw size={12} aria-hidden /> : <ArchiveRestore size={12} aria-hidden />}
        {restoring ? 'Restoring…' : failure !== null ? 'Retry' : 'Restore'}
      </Button>
      {failure !== null && (
        <span role="alert" data-testid="workspace-bugs-restore-error" className="block max-w-[240px] whitespace-normal text-right text-xs text-signal-fail">
          <span className="block font-semibold">{BUG_RESTORE_FAILURE_COPY}</span>
          <span className="block font-mono text-fg-3">{failure}</span>
        </span>
      )}
    </div>
  );
}
