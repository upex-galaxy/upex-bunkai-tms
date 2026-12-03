'use client';

import type { TestBulkEditReport, TestBulkOutcome } from '@lib/tests/bulk-edit';
import type { TestBulkEditRequest } from '@lib/tests/bulk-edit-client';
import { revalidateAfterTestBulkEdit } from '@app/(app)/atcs/actions';
import { Button } from '@components/ui/button';
import { useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { runTestBulkEdit } from '@lib/tests/bulk-edit-client';
import { describeTestBulkChange, groupTestRefusals, pluralTests, testBulkSuccessMessage } from '@lib/tests/bulk-edit-input';
import { AlertTriangle, Check, Pencil, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface TestBulkEditDialogProps {
  request: TestBulkEditRequest
  names: ReadonlyMap<string, string>
  hiddenCount: number
  // `report` is null when no answer arrived: the caller refreshes and keeps the selection.
  onFinished: (report: TestBulkEditReport | null) => void
  onCancel: () => void
  onSubmittingChange?: (submitting: boolean) => void
  onSettled?: (report: TestBulkEditReport | null) => void
}

type Failure
  = | { kind: 'rejected', message: string }
    | { kind: 'unknown' };

type Phase
  = | { kind: 'previewing' }
    | { kind: 'preview', report: TestBulkEditReport }
    | { kind: 'preview-failed', failure: Failure }
    | { kind: 'applying' }
    | { kind: 'done', report: TestBulkEditReport }
    | { kind: 'failed', failure: Failure };

export const TEST_BULK_REJECTED_COPY = 'Nothing changed.';
export const TEST_BULK_UNKNOWN_COPY = 'We could not confirm the result. Some changes may have been applied. Refresh the list to see where things stand.';
export const TEST_BULK_PREVIEW_UNKNOWN_COPY = 'We could not check this change. Nothing was written.';
export const TEST_BULK_KEPT_COPY = 'The changes that succeeded were kept. Nothing was rolled back.';
export const TEST_BULK_RACE_COPY = 'A teammate’s edit while this runs can still refuse a Test.';

const SHOWN_PER_GROUP = 5;
const SECOND_ACTIVATION_MS = 500;

function toFailure(result: { kind: 'rejected', message: string } | { kind: 'unknown' }): Failure {
  return result.kind === 'rejected' ? { kind: 'rejected', message: result.message } : { kind: 'unknown' };
}

export function TestBulkEditDialog({
  request: initialRequest,
  names: initialNames,
  hiddenCount,
  onFinished,
  onCancel,
  onSubmittingChange,
  onSettled,
}: TestBulkEditDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'previewing' });
  const applyingRef = useRef(false);
  const [request] = useState(initialRequest);
  const [names] = useState(initialNames);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    void runTestBulkEdit(request, { dryRun: true }).then((result) => {
      if (!current) { return; }
      setPhase(result.ok ? { kind: 'preview', report: result.report } : { kind: 'preview-failed', failure: toFailure(result) });
    });
    return () => { current = false; };
  }, [request]);

  useEffect(() => {
    if (phase.kind !== 'applying') { return; }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase.kind]);

  useEffect(() => {
    if (phase.kind !== 'done' && phase.kind !== 'failed') { return; }
    rootRef.current?.querySelector<HTMLElement>('[data-testid="tests-bulk-done"], [data-testid="tests-bulk-retry"], [data-testid="tests-bulk-refresh"]')?.focus();
  }, [phase.kind]);

  const apply = useCallback(async () => {
    if (applyingRef.current) { return; }
    applyingRef.current = true;
    setPhase({ kind: 'applying' });
    onSubmittingChange?.(true);

    const result = await runTestBulkEdit(request, { dryRun: false });
    const finish = () => {
      applyingRef.current = false;
      onSubmittingChange?.(false);
    };

    if (!result.ok) {
      if (result.kind === 'unknown') {
        await revalidateAfterTestBulkEdit().catch(() => {});
        onSettled?.(null);
      }
      finish();
      setPhase({ kind: 'failed', failure: toFailure(result) });
      return;
    }

    await revalidateAfterTestBulkEdit().catch(() => {});
    const { report } = result;
    if (report.refused === 0) {
      finish();
      toast.success(testBulkSuccessMessage(report));
      onFinished(report);
      return;
    }
    onSettled?.(report);
    finish();
    setPhase({ kind: 'done', report });
  }, [onFinished, onSettled, onSubmittingChange, request]);

  return (
    <div
      ref={rootRef}
      data-testid="tests-bulk-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tests-bulk-dialog-heading"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div
        id="tests-bulk-dialog-heading"
        className="mb-3 font-mono text-xs font-semibold uppercase tracking-widest text-fg-2"
      >
        {phase.kind === 'done' ? 'Bulk edit result' : 'Bulk edit Tests'}
      </div>

      <p className="m-0 mb-3 text-sm text-fg-1">
        <span data-testid="tests-bulk-change" className="font-semibold text-fg-0">{describeTestBulkChange(request.mode, request.tags)}</span>
        {' on '}
        <span data-testid="tests-bulk-count" className="font-semibold text-fg-0">{pluralTests(request.testIds.length)}</span>
        .
      </p>

      {hiddenCount > 0 && (
        <p data-testid="tests-bulk-dialog-hidden" className="m-0 mb-3 text-xs text-fg-2">
          {hiddenCount === 1
            ? '1 selected Test is hidden by your current filters.'
            : `${hiddenCount} selected Tests are hidden by your current filters.`}
        </p>
      )}

      <div aria-live="polite">
        {phase.kind === 'previewing' && (
          <div
            data-testid="tests-bulk-preview-loading"
            aria-busy="true"
            aria-label="Checking the change"
            className="mb-4 h-10 animate-pulse rounded-2 bg-surface-2"
          />
        )}

        {phase.kind === 'preview-failed' && (
          <FailureBlock failure={phase.failure} testId="tests-bulk-preview-failed" unknownCopy={TEST_BULK_PREVIEW_UNKNOWN_COPY} />
        )}

        {phase.kind === 'preview' && <ReportBlock report={phase.report} names={names} mode="preview" />}

        {phase.kind === 'applying' && (
          <p data-testid="tests-bulk-applying" role="status" className="m-0 mb-4 text-xs text-fg-2">
            Applying the change. Keep this page open until it finishes.
          </p>
        )}

        {phase.kind === 'done' && <ReportBlock report={phase.report} names={names} mode="done" />}

        {phase.kind === 'failed' && (
          <FailureBlock failure={phase.failure} testId="tests-bulk-failed" unknownCopy={TEST_BULK_UNKNOWN_COPY} />
        )}
      </div>

      {phase.kind === 'preview' && (
        <p className="m-0 mb-4 text-xs text-fg-3">{TEST_BULK_RACE_COPY}</p>
      )}

      <div className="flex items-center gap-2">
        {(phase.kind === 'previewing' || phase.kind === 'preview' || phase.kind === 'preview-failed' || phase.kind === 'applying') && (
          <>
            <Button
              type="button"
              data-testid="tests-bulk-apply"
              variant="primary"
              size="sm"
              onClick={() => { void apply(); }}
              disabled={phase.kind !== 'preview' || phase.report.changed === 0}
            >
              <Pencil size={13} aria-hidden />
              {phase.kind === 'applying'
                ? 'Applying…'
                : phase.kind === 'preview' && phase.report.changed > 0
                  ? `Apply to ${pluralTests(phase.report.changed)}`
                  : 'Apply'}
            </Button>
            <Button
              type="button"
              data-testid="tests-bulk-cancel"
              variant="ghost"
              size="sm"
              onClick={onCancel}
              disabled={phase.kind === 'applying'}
            >
              Cancel
            </Button>
          </>
        )}

        {phase.kind === 'done' && (
          <Button type="button" data-testid="tests-bulk-done" variant="primary" size="sm" onClick={() => onFinished(phase.report)}>
            <Check size={13} aria-hidden />
            Done
          </Button>
        )}

        {phase.kind === 'failed' && phase.failure.kind === 'rejected' && (
          <>
            <Button type="button" data-testid="tests-bulk-retry" variant="primary" size="sm" onClick={() => { void apply(); }}>
              <RefreshCw size={13} aria-hidden />
              Try again
            </Button>
            <Button type="button" data-testid="tests-bulk-close" variant="ghost" size="sm" onClick={onCancel}>
              Close
            </Button>
          </>
        )}

        {phase.kind === 'failed' && phase.failure.kind === 'unknown' && (
          <Button type="button" data-testid="tests-bulk-refresh" variant="primary" size="sm" onClick={() => onFinished(null)}>
            <RefreshCw size={13} aria-hidden />
            Refresh the list
          </Button>
        )}
      </div>
    </div>
  );
}

function FailureBlock({ failure, testId, unknownCopy }: { failure: Failure, testId: string, unknownCopy: string }) {
  if (failure.kind === 'unknown') {
    return (
      <div role="alert" data-testid={testId} className="mb-4 flex items-start gap-2 text-xs text-signal-fail">
        <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
        <p data-testid="tests-bulk-unknown" className="m-0">{unknownCopy}</p>
      </div>
    );
  }
  return (
    <div role="alert" data-testid={testId} className="mb-4 text-xs text-signal-fail">
      <p className="m-0 font-semibold">{TEST_BULK_REJECTED_COPY}</p>
      <p data-testid="tests-bulk-server-message" className="m-0 mt-0.5 font-mono text-fg-3">{failure.message}</p>
    </div>
  );
}

function testLabel(outcome: TestBulkOutcome, names: ReadonlyMap<string, string>): string {
  return names.get(outcome.test_id) ?? outcome.test_id.slice(0, 8);
}

function ReportBlock({ report, names, mode }: { report: TestBulkEditReport, names: ReadonlyMap<string, string>, mode: 'preview' | 'done' }) {
  const groups = groupTestRefusals(report);
  const preview = mode === 'preview';
  return (
    <div data-testid={preview ? 'tests-bulk-preview' : 'tests-bulk-result'} className="mb-4 flex flex-col gap-2 text-sm text-fg-1">
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        <li data-testid="tests-bulk-n-changed">
          <span className="font-semibold text-fg-0">{report.changed}</span>
          {preview ? ' will change' : ' changed'}
        </li>
        <li data-testid="tests-bulk-n-unchanged">
          <span className="font-semibold text-fg-0">{report.unchanged}</span>
          {preview ? ' already as requested (no write)' : ' already as requested'}
        </li>
        <li data-testid="tests-bulk-n-refused">
          <span className="font-semibold text-fg-0">{report.refused}</span>
          {preview ? ' will be refused' : ' not changed'}
        </li>
      </ul>

      {report.changed === 0 && preview && (
        <p data-testid="tests-bulk-nothing" className="m-0 text-xs text-fg-2">Nothing to change.</p>
      )}

      {groups.length > 0 && (
        <div
          role={preview ? undefined : 'alert'}
          data-testid="tests-bulk-refusals"
          className="rounded-2 border border-signal-blocked bg-signal-blocked-bg p-3"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-signal-blocked" aria-hidden />
            <div className="flex min-w-0 flex-col gap-2">
              {groups.map(group => (
                <div key={group.reason} data-testid={`tests-bulk-refusal-${group.reason}`}>
                  <p className="m-0 font-semibold text-fg-0">
                    {group.label}
                    {' ('}
                    {group.outcomes.length}
                    )
                  </p>
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs text-fg-1">
                    {group.outcomes.slice(0, SHOWN_PER_GROUP).map(o => (
                      <li key={o.test_id} className="truncate" title={testLabel(o, names)}>{testLabel(o, names)}</li>
                    ))}
                    {group.outcomes.length > SHOWN_PER_GROUP && (
                      <li className="text-fg-3">{`and ${group.outcomes.length - SHOWN_PER_GROUP} more`}</li>
                    )}
                  </ul>
                </div>
              ))}
              {!preview && <p className="m-0 text-xs text-fg-2">{TEST_BULK_KEPT_COPY}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Once a write has an outcome, closing from outside counts as Done or Refresh.
export function TestBulkEditOverlay(props: Omit<TestBulkEditDialogProps, 'onSubmittingChange' | 'onSettled'>) {
  const { onCancel, onFinished } = props;
  const panelRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const settledRef = useRef<{ report: TestBulkEditReport | null } | null>(null);
  const openedAtRef = useRef(Number.POSITIVE_INFINITY);

  const requestClose = useCallback(() => {
    if (submittingRef.current) { return; }
    if (settledRef.current) { onFinished(settledRef.current.report); }
    else { onCancel(); }
  }, [onCancel, onFinished]);

  useModalDismiss(true, requestClose, panelRef);

  // The second click of a double click lands on the backdrop and a second Enter on the focused Cancel.
  const clickOutside = useCallback(() => {
    if (performance.now() - openedAtRef.current >= SECOND_ACTIVATION_MS) { requestClose(); }
  }, [requestClose]);
  const cancel = useCallback(() => {
    if (performance.now() - openedAtRef.current >= SECOND_ACTIVATION_MS) { onCancel(); }
  }, [onCancel]);

  useEffect(() => {
    openedAtRef.current = performance.now();
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.querySelector<HTMLElement>('[data-testid="tests-bulk-cancel"]')?.focus();
    return () => {
      if (opener?.isConnected) { opener.focus(); }
    };
  }, []);

  const onSubmittingChange = useCallback((submitting: boolean) => { submittingRef.current = submitting; }, []);
  const onSettled = useCallback((report: TestBulkEditReport | null) => { settledRef.current = { report }; }, []);

  return (
    <div
      data-testid="tests-bulk-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onClick={clickOutside}
    >
      <div ref={panelRef} className="w-full max-w-[460px]" onClick={e => e.stopPropagation()}>
        <TestBulkEditDialog {...props} onCancel={cancel} onSubmittingChange={onSubmittingChange} onSettled={onSettled} />
      </div>
    </div>
  );
}
