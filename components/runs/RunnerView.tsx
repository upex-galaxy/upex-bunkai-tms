'use client';

import type { RunReportUpload } from '@components/runs/RunSubmissionProvenance';
import type { StepAttachment } from '@lib/runs/evidence-view';
import type { StepMarkStatus } from '@lib/runs/mark-step-view';
import type { PasteFieldContext, PasteSink } from '@lib/runs/paste-evidence';
import type { RealtimeConnectionStatus } from '@lib/runs/realtime-run-channel';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useWorkbench } from '@app/(app)/projects/[projectSlug]/workbench-context';
import { BugFormDialog } from '@components/bugs/BugFormDialog';
import { CiContextRow } from '@components/runs/CiContext';
import { DownloadJunitButton } from '@components/runs/DownloadJunitButton';
import { RunModeBadge } from '@components/runs/RunModeBadge';
import { RunSubmissionProvenance } from '@components/runs/RunSubmissionProvenance';
import { StepEvidence } from '@components/runs/StepEvidence';
import { Button, buttonVariants } from '@components/ui/button';
import { backdropDismissProps, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { compareHref, shouldShowCompareControl } from '@lib/runs/compare-view';
import { groupAttachmentsByStep } from '@lib/runs/evidence-view';
import {
  hasFailedOrBlockedStep,
  isEvidenceLinkOpenable,
  resolveAtcVerdictBadge,
  resolveStatusDotToken,
  resolveStepMarkControlState,
  RUN_STEP_MARKING_CLOSED_MESSAGE,
  validateMarkStepForm,
} from '@lib/runs/mark-step-view';
import { clipboardFiles, clipboardHasPlainText, namePastedFiles, pasteSuccessMessage, resolvePasteAction } from '@lib/runs/paste-evidence';
import {
  buildRunChannelConfig,
  createRefetchScheduler,
  shouldReconcileOnStatusChange,
} from '@lib/runs/realtime-run-channel';
import { buildReportBugPrefill, shouldShowReportBugButton } from '@lib/runs/report-bug-view';
import {
  adjacentStepId,
  initialCursorStepId,
  isCommitChord,
  isEditableTarget,
  isMacPlatform,
  isModalOverlayOpen,
  MARK_NOT_ALLOWED_MESSAGE,
  REPORT_BUG_NOT_ALLOWED_MESSAGE,
  REPORT_BUG_NOT_FAILED_MESSAGE,
  resolveRunnerShortcut,
  runStepOrder,
} from '@lib/runs/runner-keyboard';
import { FINISH_VERDICT_CONTRADICTS_RESULTS_MESSAGE, RUN_STEP_EVIDENCE_URL_MAX, RUN_STEP_NOTE_MAX } from '@lib/runs/validation';
import { createClient } from '@lib/supabase/client';
import { subscribeWithUserAuth } from '@lib/supabase/realtime-auth';
import { isWorkspaceDeletedRefusal, WORKSPACE_DELETED_LANDING } from '@lib/workspaces/deleted-notice';
import { Ban, Bug, Check, ChevronLeft, Flag, GitCompareArrows, Play, Square, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

// BK-34 — the manual runner view. A projection of the composed Run payload
// (`bunkai_get_run_expanded`): the snapshot chain rendered as a checklist.
// BK-36 adds the Abort affordance: a running run can be aborted with
// a reason (member+), closing it and skipping the not-yet-executed steps. BK-39
// adds the symmetric Finish affordance: a running run can be finished with a
// final verdict (passed | failed, member+), closing it and skipping the
// not-yet-executed steps. BK-35 adds the per-step mark controls
// (pass/fail/block, optional note + evidence link), the ATC verdict badge, and
// the Realtime subscription (ADR-0010) that lets a second viewer see both move
// live without refreshing. Shape mirrors the GET /api/v1/runs/[id] contract.
// CLIENT component because it registers its `test_title` as the run tab's label
// via the workbench provider and owns the abort + finish + mark form state.

// BK-36 — frozen AC copy. Mirrors lib/runs/validation.ts so the client renders
// the agreed message without a round-trip on the short-reason case.
const ABORT_REASON_MIN = 3;
const ABORT_REASON_MAX = 500;
const ABORT_REASON_TOO_SHORT_MESSAGE = `Please give a reason of at least ${ABORT_REASON_MIN} characters`;

export type RunStatus = 'running' | 'passed' | 'failed' | 'aborted';
export type StepStatus = 'pending' | 'passed' | 'failed' | 'blocked' | 'skipped';
// BK-39 — the two final verdicts a run can be finished with.
export type RunVerdict = 'passed' | 'failed';

export interface RunStep {
  id: string
  atc_step_id: string | null
  position: number
  content: string
  input_data: string | null
  expected: string | null
  status: StepStatus
  note: string | null
  evidence_url: string | null
  executed_at: string | null
}

export interface RunAtc {
  id: string
  atc_id: string
  position: number
  atc_title: string
  status: StepStatus
  steps: RunStep[]
}

export interface RunDetail {
  id: string
  workspace_id: string
  project_id: string
  test_id: string
  environment_id: string
  environment_name: string | null
  status: RunStatus
  abort_reason: string | null
  executor_mode: string
  executor_user_id: string | null
  // BK-222 — present on every composed Run (bunkai_run_json since 0121); optional here so
  // fixtures built before it keep type-checking. Null / empty for runs started by hand.
  executor_name?: string | null
  evidence_urls?: string[]
  commit?: string | null
  branch?: string | null
  pipeline_name?: string | null
  pipeline_url?: string | null
  report?: RunReportUpload | null
  test_title: string
  version: number
  started_at: string | null
  finished_at: string | null
  created_at: string
  updated_at: string
  atc_count: number
  step_count: number
  // BK-40 — already part of the composed `bunkai_run_json` payload since
  // BK-38's module snapshot (0040_run_module_snapshot.sql); not previously
  // surfaced on this type because nothing needed it before the bug-report
  // dialog's read-only "Module" field (Technical Decision 9). Null only when
  // the Run's chain-position-1 ATC's module was later deleted.
  module_id: string | null
  module_name: string | null
  atcs: RunAtc[]
}

interface RunnerViewProps {
  run: RunDetail
  projectSlug: string
  repositoryUrl?: string | null
  canConfigureRepository?: boolean
  // BK-36 — member+ may abort; viewers get the read-only runner (no Abort button).
  canAbort?: boolean
  // BK-39 — same member+ write gate as abort; viewers get no Finish button.
  canFinish?: boolean
  // BK-35 (Q4) — same member+ write gate; viewers get no per-step mark
  // controls at all (structurally absent, not merely hidden — see
  // resolveStepMarkControlState in lib/runs/mark-step-view.ts).
  canMark?: boolean
  // BK-40 — same member+ write gate (the API's `atc:write` capability);
  // viewers get no "Report bug" affordance at all. Unlike canMark, filing a
  // bug is NOT gated on the run still being 'running' — a failure already
  // happened and stays reportable after the run closes (no AC ties bug
  // filing to run status, see shouldShowReportBugButton).
  canReportBug?: boolean
  // BK-40 — per-ATC module name (atc_id -> module name), for the "Report bug"
  // dialog's read-only Module field. `run.module_name` alone is only the
  // chain-position-1 snapshot — wrong whenever the Test's chain spans more
  // than one module. Missing entries (atc_id not in the map) fall back to
  // the run-level snapshot.
  atcModuleNames?: Record<string, string>
  // BK-212 Slice 2 — the bug a notification's deep link points at (`?bugId=`,
  // resolved + RLS/run-scoped server-side by the page). `null`/absent renders
  // this view exactly as it did before this story: no banner, no highlight.
  linkedBug?: LinkedBugSummary | null
  // BK-593 - member+ may attach evidence images (same role gate as marking, but the runner only
  // offers it while the run is running). `initialAttachments` are the committed images the page
  // read through RLS; viewers get them read-only.
  canAttach?: boolean
  initialAttachments?: StepAttachment[]
  // Whose images show a Remove control (the uploader only).
  currentUserId?: string
}

// BK-212 Slice 2 — pre-formatted (severity/status label + `.status-chip`
// token) summary of the bug a notification deep-links to, mirroring
// `lib/bugs/list-view.ts`'s `formatBugListRow` shape rather than re-deriving
// labels/tokens here — same chip vocabulary the standalone bugs list already
// renders (BugsListView.tsx).
export interface LinkedBugSummary {
  id: string
  title: string
  severityLabel: string
  severityToken: string
  statusLabel: string
  statusToken: string
  // The run_step_id this bug was filed against (0046_bugs.sql provenance) —
  // null for a bug filed against the run but not tied to one step (should
  // not happen for a run-linked bug in practice, but stays defensive). When
  // set, the matching step is highlighted + scrolled into view on mount.
  runStepId: string | null
}

// Shared error-envelope shape for both run terminal actions (abort + finish).
interface RunActionErrorBody {
  error?: { message?: string }
}

// Map a run status to the status-chip's `data-status` token (the CSS keys differ
// from the API verbs: 'passed' -> 'pass', 'failed' -> 'fail').
function statusChipToken(status: RunStatus): string {
  switch (status) {
    case 'passed': return 'pass';
    case 'failed': return 'fail';
    case 'aborted': return 'aborted';
    case 'running': return 'running';
  }
}

// BK-39 — deterministic UTC rendering of the finish timestamp. This is a CLIENT
// component but still server-renders the first paint, so `toLocale*` would drift
// between the server + browser timezone and trip a hydration mismatch; slicing
// the ISO string is timezone-stable on both. '2026-06-25T14:32:10Z' -> '2026-06-25 14:32 UTC'.
function formatFinishedAt(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

// BK-1129 — BK-512 Scenario N3: the Runner's workspace was deleted. A FULL
// load, not router.replace: the (app) layout is shared with /home, so a client
// navigation would keep the stale shell (sidebar + the notice's workspace name)
// instead of re-running the AC-09 resolver.
function leaveDeletedWorkspace(): void {
  window.location.assign(WORKSPACE_DELETED_LANDING);
}

// Stable default: a fresh `[]` per render would re-run the effect that resets the attachments.
const NO_ATTACHMENTS: StepAttachment[] = [];

const subscribeToNothing = () => () => {};
const readIsMac = () => isMacPlatform(navigator);
const readIsMacOnServer = () => false;

const VERDICT_KBD: Record<StepMarkStatus, string> = { passed: 'P', failed: 'F', blocked: 'B' };

export function RunnerView({ run, projectSlug, repositoryUrl = null, canConfigureRepository = false, canAbort = false, canFinish = false, canMark = false, canReportBug = false, atcModuleNames = {}, linkedBug = null, canAttach = false, initialAttachments = NO_ATTACHMENTS, currentUserId = '' }: RunnerViewProps) {
  const { registerRunLabel } = useWorkbench();
  const router = useRouter();

  // Local view of the run so the abort response updates the UI in place (status,
  // reason, skipped steps) without waiting for the server re-render; router.refresh
  // then reconciles with the canonical read.
  const [view, setView] = useState<RunDetail>(run);

  // Abort modal state.
  const [modalOpen, setModalOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [abortError, setAbortError] = useState<string | null>(null);

  // BK-39 — finish modal state. `submitting` is shared with abort: only one of the
  // two modals can be open at a time, so a single in-flight flag is sufficient.
  const [finishModalOpen, setFinishModalOpen] = useState(false);
  const [verdict, setVerdict] = useState<RunVerdict | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);

  // BK-35 — mark-form state. Inline (per-step), not a modal like abort/finish,
  // but still a SINGLE open form at a time: `markStepId` names which step's
  // form is open, `markStatus` which of pass/fail/block was picked. Kept out
  // of the abort/finish `submitting` flag on purpose — marking a step doesn't
  // touch the run's own row, so it can legitimately happen concurrently with
  // (rather than being blocked by) an in-flight abort/finish submit.
  const [markStepId, setMarkStepId] = useState<string | null>(null);
  const [markStatus, setMarkStatus] = useState<StepMarkStatus | null>(null);
  const [markNote, setMarkNote] = useState('');
  const [markEvidenceUrl, setMarkEvidenceUrl] = useState('');
  const [markSubmitting, setMarkSubmitting] = useState(false);
  const [markError, setMarkError] = useState<string | null>(null);

  // BK-40 — Report-bug dialog state. Names the OPEN step by id only (unlike
  // the mark-form's several parallel fields above) because BugFormDialog owns
  // its own internal field state; RunnerView's only job is which step (if
  // any) the dialog is open for, mirroring how markStepId names the open
  // mark-form without RunnerView owning its note/evidence text too.
  const [bugDialogStepId, setBugDialogStepId] = useState<string | null>(null);

  // BK-600 BR-1: the cursor is this tester's local view, by step id; another actor's mark never moves it.
  const [cursorStepId, setCursorStepId] = useState<string | null>(() => initialCursorStepId(runStepOrder(run.atcs)));
  const isMac = useSyncExternalStore(subscribeToNothing, readIsMac, readIsMacOnServer);
  const focusNoteForStepRef = useRef<string | null>(null);

  // Keep the local view in sync if the server hands down a fresh payload.
  useEffect(() => {
    setView(run);
  }, [run]);

  // BK-593 - committed evidence images. Local state so an upload shows at once; a fresh server
  // payload (router.refresh after a Realtime change) replaces it.
  const [attachments, setAttachments] = useState<StepAttachment[]>(initialAttachments);
  useEffect(() => {
    setAttachments(initialAttachments);
  }, [initialAttachments]);
  const attachmentsByStep = groupAttachmentsByStep(attachments);
  const addAttachment = (attachment: StepAttachment) => {
    setAttachments(list => (list.some(a => a.id === attachment.id) ? list : [...list, attachment]));
  };
  const removeAttachment = (attachmentId: string) => {
    setAttachments(list => list.filter(a => a.id !== attachmentId));
  };
  const pasteSinksRef = useRef<Map<string, PasteSink>>(new Map());
  const registerPasteSink = useCallback((stepId: string, sink: PasteSink | null) => {
    if (sink) { pasteSinksRef.current.set(stepId, sink); }
    else { pasteSinksRef.current.delete(stepId); }
  }, []);

  // BK-212 Slice 2 — scroll the deep-linked bug's originating step into view
  // once, on first paint (mirrors AC1's "clicking it takes her to that bug
  // with its run context" — landing on the page alone isn't enough, the
  // specific step needs to be reachable without hunting through the chain).
  // A ref map keyed by step id (not a single ref) because the highlighted
  // step is data-driven, not the first/last one.
  const stepRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  useEffect(() => {
    if (!linkedBug?.runStepId) { return; }
    stepRefs.current.get(linkedBug.runStepId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // Deliberately runs once per linked step id, not on every `view` update —
    // re-scrolling on an unrelated realtime refresh would yank the viewport
    // out from under whoever is reading the page.
  }, [linkedBug?.runStepId]);

  // Refine the run tab's placeholder label ('Run') to the test title once the
  // composed payload is in hand. `registerRunLabel` is stable + a no-op when the
  // label is unchanged, so this settles after first paint.
  useEffect(() => {
    registerRunLabel(view.id, view.test_title);
  }, [registerRunLabel, view.id, view.test_title]);

  // BK-35 / ADR-0010 (RT-2) — Realtime subscription: a second viewer watching
  // the same Run sees a mark's verdict/progress move live, without refreshing
  // (AC4). The run's `atcs` (and their ids) are already part of `view` — no
  // separate fetch or prop needed (buildRunChannelConfig's own
  // `RunChannelSource` shape is structurally satisfied by `view` as-is).
  // Scoped to `[view.id]` only: the run_atc id set is fixed for a Run's
  // lifetime (run_atcs rows are only ever created once, at run start), and a
  // closed run never changes again, so the effect checks `running` once at
  // mount/id-change time rather than re-subscribing on every status flip.
  const prevRealtimeStatusRef = useRef<RealtimeConnectionStatus | null>(null);
  useEffect(() => {
    if (view.status !== 'running') {
      return;
    }

    const supabase = createClient();
    const config = buildRunChannelConfig(view);
    prevRealtimeStatusRef.current = null;

    const refetchRun = async () => {
      try {
        const response = await fetch(`/api/v1/runs/${view.id}`);
        if (!response.ok) {
          // BK-1129 — BK-512 N3: a not-found that says the workspace was
          // deleted is permanent, not a blip. Hand over to the shell, which
          // re-points the caller and says why; anything else stays silent.
          const body: unknown = await response.json().catch(() => null);
          if (isWorkspaceDeletedRefusal(response.status, body)) {
            leaveDeletedWorkspace();
          }
          return;
        }
        const body = (await response.json().catch(() => null)) as { run?: RunDetail } | null;
        if (body?.run) {
          setView(body.run);
        }
      }
      catch {
        // Silent — a transient network blip just means the next event or
        // reconnect retries via this same path (mirrors this repo's utility
        // silent-fail contract for non-user-initiated background work).
      }
    };

    const scheduler = createRefetchScheduler(() => { void refetchRun(); });

    const channel = supabase.channel(config.channelName);
    for (const binding of config.bindings) {
      channel.on<Record<string, unknown>>(
        'postgres_changes',
        { event: binding.event, schema: binding.schema, table: binding.table, filter: binding.filter },
        () => scheduler.trigger(),
      );
    }
    // BK-1279: join as the signed-in user, never as anon.
    const cancelJoin = subscribeWithUserAuth({
      realtime: supabase.realtime,
      channel,
      callback: (status) => {
        // realtime-js reports a nominal string enum; normalize to a plain
        // string so it compares cleanly against RealtimeConnectionStatus.
        const next = String(status) as RealtimeConnectionStatus;
        if (shouldReconcileOnStatusChange(prevRealtimeStatusRef.current, next)) {
          scheduler.trigger();
        }
        prevRealtimeStatusRef.current = next;
      },
    });

    return () => {
      cancelJoin();
      scheduler.cancel();
      void supabase.removeChannel(channel);
    };
    // Deliberately scoped to [view.id] only — see the comment above this
    // effect (the run_atc id set is fixed for a Run's lifetime, and a closed
    // run never changes again, so re-subscribing on every `view` update
    // would be wasted churn, not a correctness issue).
  }, [view.id]);

  // Progress: every snapshot step starts 'pending'; a step counts as done once
  // its status moves off 'pending'. At creation this renders 0%.
  const total = view.step_count;
  const done = view.atcs.reduce(
    (acc, atc) => acc + atc.steps.filter(s => s.status !== 'pending').length,
    0,
  );
  const pct = total ? Math.round((done / total) * 100) : 0;

  const showAbort = canAbort && view.status === 'running';
  const showFinish = canFinish && view.status === 'running';

  // BK-39 — steps still 'pending' will be marked 'skipped' on finish; surfaced in
  // the modal so the user knows what closing the run leaves behind.
  const pendingSteps = view.atcs.reduce(
    (acc, atc) => acc + atc.steps.filter(s => s.status === 'pending').length,
    0,
  );
  const passVerdictBlocked = hasFailedOrBlockedStep(view.atcs);
  const selectedVerdict = passVerdictBlocked && verdict === 'passed' ? null : verdict;

  // BK-40 — resolve the ATC + step the open bug dialog (if any) belongs to,
  // so its prefill can be derived. A flat find over the (small, per-Run)
  // atcs/steps tree — no separate index is worth maintaining for this.
  const bugDialogStep = bugDialogStepId
    ? view.atcs
      .flatMap(atc => atc.steps.map(step => ({ atc, step })))
      .find(({ step }) => step.id === bugDialogStepId) ?? null
    : null;
  const bugPrefill = bugDialogStep
    ? buildReportBugPrefill({
        atcTitle: bugDialogStep.atc.atc_title,
        stepContent: bugDialogStep.step.content,
        stepEvidenceUrl: bugDialogStep.step.evidence_url,
      })
    : null;

  const openModal = () => {
    setReason('');
    setAbortError(null);
    setModalOpen(true);
  };

  const closeModal = () => {
    if (submitting) { return; }
    setModalOpen(false);
  };

  const handleAbort = async () => {
    if (submitting) { return; }
    // Client-side guard: render the AC-exact short-reason message without a
    // round-trip (the server enforces the same bound as the source of truth).
    const trimmed = reason.trim();
    if (trimmed.length < ABORT_REASON_MIN) {
      setAbortError(ABORT_REASON_TOO_SHORT_MESSAGE);
      return;
    }

    setSubmitting(true);
    setAbortError(null);
    try {
      const response = await fetch(`/api/v1/runs/${view.id}/abort`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: trimmed }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as RunActionErrorBody;
        if (isWorkspaceDeletedRefusal(response.status, body)) {
          // BK-1129 — the workspace was deleted under this Runner (BK-512 N3).
          setSubmitting(false);
          leaveDeletedWorkspace();
          return;
        }
        // Server copy is rendered VERBATIM (frozen AC messages, e.g. the 409
        // "This run is already closed and cannot be aborted.").
        setAbortError(body.error?.message ?? 'Could not abort the run.');
        setSubmitting(false);
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { run?: RunDetail };
      if (body.run) {
        setView(body.run);
      }
      setModalOpen(false);
      setSubmitting(false);
      toast.success('Run aborted');
      router.refresh();
    }
    catch (err) {
      setAbortError(err instanceof Error ? err.message : 'Network error.');
      setSubmitting(false);
    }
  };

  // BK-39 — finish flow, mirroring the abort flow above.
  const openFinishModal = () => {
    setVerdict(null);
    setFinishError(null);
    setFinishModalOpen(true);
  };

  const closeFinishModal = () => {
    if (submitting) { return; }
    setFinishModalOpen(false);
  };

  const abortPanelRef = useRef<HTMLDivElement>(null);
  const finishPanelRef = useRef<HTMLDivElement>(null);
  useModalDismiss(modalOpen, () => {
    if (reason === '') { closeModal(); }
  }, abortPanelRef);
  useModalDismiss(finishModalOpen, closeFinishModal, finishPanelRef);
  useEffect(() => {
    if (modalOpen) { abortPanelRef.current?.querySelector<HTMLElement>('[data-testid="runner-abort-reason-input"]')?.focus(); }
  }, [modalOpen]);
  useEffect(() => {
    if (finishModalOpen) { finishPanelRef.current?.querySelector<HTMLElement>('[aria-pressed]:not(:disabled)')?.focus(); }
  }, [finishModalOpen]);

  const handleFinish = async () => {
    // The Confirm button is disabled until a verdict is picked (and while
    // submitting), so finishing without a verdict can't reach here; the server
    // re-validates as the source of truth, returning the AC-exact 422 copy.
    if (submitting || !selectedVerdict) { return; }

    setSubmitting(true);
    setFinishError(null);
    try {
      const response = await fetch(`/api/v1/runs/${view.id}/finish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ verdict: selectedVerdict }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as RunActionErrorBody;
        if (isWorkspaceDeletedRefusal(response.status, body)) {
          // BK-1129 — the workspace was deleted under this Runner (BK-512 N3).
          setSubmitting(false);
          leaveDeletedWorkspace();
          return;
        }
        // Server copy is rendered VERBATIM (frozen AC messages, e.g. the 409
        // "This run is already closed and cannot be finished.").
        setFinishError(body.error?.message ?? 'Could not finish the run.');
        setSubmitting(false);
        return;
      }
      // The finish route always returns the composed run on success; reflect the
      // server-stamped status + finished_at (never a client clock).
      const body = (await response.json().catch(() => ({}))) as { run?: RunDetail };
      if (body.run) {
        setView(body.run);
      }
      setFinishModalOpen(false);
      setSubmitting(false);
      toast.success('Run finished');
      router.refresh();
    }
    catch (err) {
      setFinishError(err instanceof Error ? err.message : 'Network error.');
      setSubmitting(false);
    }
  };

  const stepOrder = runStepOrder(view.atcs);
  const cursorStep = cursorStepId ? stepOrder.find(step => step.id === cursorStepId) ?? null : null;
  const verdictKeysLive = canMark && view.status === 'running';
  const modKey = isMac ? '⌘' : 'Ctrl';

  const moveCursorTo = (stepId: string) => {
    setCursorStepId(stepId);
    const element = stepRefs.current.get(stepId);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: 'nearest' });
  };

  // BK-35 — mark flow. Opening the form for a DIFFERENT step starts from the
  // step's recorded note + evidence link (BK-600 BR-14, empty for an unrun
  // step); re-picking a status on the SAME (already open) step preserves
  // whatever the user already typed (AC6/Q7 — switching the pick is not a
  // fresh start).
  const openMarkForm = (step: RunStep, status: StepMarkStatus) => {
    if (markSubmitting) { return; }
    if (markStepId !== step.id) {
      setMarkNote(step.note ?? '');
      setMarkEvidenceUrl(step.evidence_url ?? '');
    }
    setMarkStepId(step.id);
    setMarkStatus(status);
    setMarkError(null);
  };

  const closeMarkForm = () => {
    if (markSubmitting) { return; }
    setMarkStepId(null);
    setMarkStatus(null);
  };

  const handleMarkSubmit = async () => {
    if (markSubmitting || !markStepId || !markStatus) { return; }

    // Immediate, field-specific feedback ahead of the round trip — mirrors
    // handleAbort's client-side short-reason check. The RPC stays the
    // enforcement point of record for a direct/non-UI caller.
    const validationError = validateMarkStepForm({ note: markNote, evidenceUrl: markEvidenceUrl });
    if (validationError) {
      setMarkError(validationError);
      return;
    }

    setMarkSubmitting(true);
    setMarkError(null);
    try {
      const response = await fetch(`/api/v1/runs/${view.id}/steps/${markStepId}/mark`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          status: markStatus,
          note: markNote,
          evidence_url: markEvidenceUrl,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as RunActionErrorBody;
        if (isWorkspaceDeletedRefusal(response.status, body)) {
          // BK-1129 — the workspace was deleted under this Runner (BK-512 N3).
          setMarkSubmitting(false);
          leaveDeletedWorkspace();
          return;
        }
        // Server copy is rendered VERBATIM (409's frozen "already closed"
        // copy, the 403 non-disclosing membership message, or the 422
        // validation envelope) — same convention as abort/finish.
        setMarkError(body.error?.message ?? 'Could not mark this step.');
        setMarkSubmitting(false);
        return;
      }
      // Reflects the server-computed run (verdict rollup + progress) on the
      // ACTING user's own tab instantly; the Realtime subscription above is
      // what carries this same update to a second viewer's tab (AC4).
      // Deliberately NO router.refresh() here (unlike handleAbort/handleFinish):
      // those are one-time terminal actions where re-syncing the broader
      // server-rendered page matters; a step can be (re-)marked many times in
      // one session. setView above keeps this tab authoritative immediately,
      // and the Realtime effect's reconcile-on-(re)connect logic
      // (shouldReconcileOnStatusChange, lib/runs/realtime-run-channel.ts)
      // self-heals any drift from concurrent marks by other observers — so a
      // full server round-trip per mark would just be pure churn.
      const body = (await response.json().catch(() => ({}))) as { run?: RunDetail };
      if (body.run) {
        setView(body.run);
      }
      const committedStepId = markStepId;
      setMarkStepId(null);
      setMarkStatus(null);
      setMarkNote('');
      setMarkEvidenceUrl('');
      setMarkSubmitting(false);
      toast.success('Step marked');
      moveCursorTo(adjacentStepId(stepOrder, committedStepId, 'next') ?? committedStepId);
    }
    catch (err) {
      setMarkError(err instanceof Error ? err.message : 'Network error.');
      setMarkSubmitting(false);
    }
  };

  const onRunnerKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) { return; }
    const shortcut = resolveRunnerShortcut(event, isMac);
    if (!shortcut || !cursorStep) { return; }
    if (isEditableTarget(event.target) || isModalOverlayOpen(document)) { return; }
    event.preventDefault();

    switch (shortcut.kind) {
      case 'move': {
        const target = adjacentStepId(stepOrder, cursorStep.id, shortcut.direction);
        if (target) { moveCursorTo(target); }
        return;
      }
      case 'advance': {
        if (markStepId) {
          void handleMarkSubmit();
          return;
        }
        const target = adjacentStepId(stepOrder, cursorStep.id, 'next');
        if (target) { moveCursorTo(target); }
        return;
      }
      case 'verdict': {
        if (!verdictKeysLive) {
          toast.info(canMark ? RUN_STEP_MARKING_CLOSED_MESSAGE : MARK_NOT_ALLOWED_MESSAGE);
          return;
        }
        if (markSubmitting) { return; }
        focusNoteForStepRef.current = cursorStep.id;
        openMarkForm(cursorStep, shortcut.status);
        return;
      }
      case 'report-bug': {
        if (!canReportBug) {
          toast.info(REPORT_BUG_NOT_ALLOWED_MESSAGE);
          return;
        }
        if (!shouldShowReportBugButton({ canReportBug, stepStatus: cursorStep.status })) {
          toast.info(REPORT_BUG_NOT_FAILED_MESSAGE);
          return;
        }
        setBugDialogStepId(cursorStep.id);
      }
    }
  };

  // BK-2784 - paste a screenshot onto a step. The target is the step holding the keyboard focus,
  // otherwise the current step; pasting never moves the cursor. The decision lives in
  // `resolvePasteAction`; this only reads the DOM and hands the files to the step's evidence control.
  const onRunnerPaste = (event: ClipboardEvent) => {
    if (event.defaultPrevented) { return; }
    const clipboard = event.clipboardData;
    const files = clipboardFiles(clipboard);
    const target = event.target;
    const stepElement = target instanceof Element ? target.closest('[data-step-id]') : null;
    let field: PasteFieldContext = 'none';
    if (isEditableTarget(target)) { field = stepElement ? 'step-text-field' : 'other-editable'; }
    const action = resolvePasteAction({
      dialogOpen: isModalOverlayOpen(document),
      field,
      fileCount: files.length,
      hasPlainText: clipboardHasPlainText(clipboard),
      canAttach,
      running: view.status === 'running',
    });
    if (action.kind === 'ignore') { return; }
    const targetStepId = stepElement?.getAttribute('data-step-id') ?? cursorStepId;
    if (!targetStepId) { return; }
    event.preventDefault();
    if (action.kind === 'refuse') {
      toast.info(action.message);
      return;
    }
    const sink = pasteSinksRef.current.get(targetStepId);
    const place = view.atcs.flatMap(atc => atc.steps.map(step => ({ id: step.id, atcPosition: atc.position, stepPosition: step.position }))).find(entry => entry.id === targetStepId);
    if (!sink || !place) { return; }
    void (async () => {
      const added = await sink(await namePastedFiles(files, new Date()));
      if (added > 0) { toast.success(pasteSuccessMessage({ added, atcPosition: place.atcPosition, stepPosition: place.stepPosition })); }
    })();
  };

  const runnerPasteRef = useRef(onRunnerPaste);
  useEffect(() => { runnerPasteRef.current = onRunnerPaste; });
  useEffect(() => {
    const listener = (event: ClipboardEvent) => runnerPasteRef.current(event);
    window.addEventListener('paste', listener);
    return () => window.removeEventListener('paste', listener);
  }, []);

  const runnerKeyDownRef = useRef(onRunnerKeyDown);
  useEffect(() => { runnerKeyDownRef.current = onRunnerKeyDown; });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => runnerKeyDownRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  useEffect(() => {
    if (!markStepId || focusNoteForStepRef.current !== markStepId) { return; }
    focusNoteForStepRef.current = null;
    document.getElementById(`mark-note-${markStepId}`)?.focus();
  }, [markStepId, markStatus]);

  const onMarkFormKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isCommitChord(event.nativeEvent, isMac) || isModalOverlayOpen(document)) { return; }
    event.preventDefault();
    event.stopPropagation();
    void handleMarkSubmit();
  };

  return (
    <div
      data-testid="runner-view"
      className="flex flex-1 flex-col overflow-hidden bg-surface-1"
    >
      {/* header: full-width bar, content in the same centered reading column as
          the body — mirrors TestDetailView chrome (back link + breadcrumb), with
          a status chip + environment name on the right. */}
      <div className="flex h-9 flex-shrink-0 items-center border-b border-stroke-1 px-4">
        <div className="mx-auto flex w-full max-w-[820px] items-center gap-2">
          <Link
            href={`/projects/${projectSlug}`}
            data-testid="runner-back"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-2 border border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:bg-surface-3 hover:text-fg-0"
            title="Back to project"
          >
            <ChevronLeft size={13} />
          </Link>
          <Play size={13} className="shrink-0 text-fg-3" />
          <Link
            href={`/projects/${projectSlug}`}
            className="shrink-0 text-xs text-fg-3 hover:text-fg-1 hover:underline"
          >
            Runs
          </Link>
          <span className="shrink-0 text-xs text-fg-4">/</span>
          <h1
            data-testid="runner-title"
            className="min-w-0 truncate text-sm font-semibold text-fg-0"
          >
            {view.test_title}
          </h1>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span
              data-testid="runner-status"
              className="status-chip"
              data-status={statusChipToken(view.status)}
            >
              {view.status}
            </span>
            <RunModeBadge executorMode={view.executor_mode} />
            <span
              data-testid="runner-env"
              className="inline-flex items-center rounded-1 border border-stroke-2 bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-fg-3"
            >
              {view.environment_name ?? 'unknown env'}
            </span>
            {/* BK-442 — compare with the previous run: a READ link, offered to every
                member including viewers (no role gate), on every passed, failed or
                aborted run and never while the run is still running. The view tracks
                live status, so it appears the moment the run closes. */}
            {shouldShowCompareControl(view.status) && (
              <Link
                href={compareHref(projectSlug, view.id)}
                data-testid="runner-compare-button"
                className={buttonVariants({ size: 'sm' })}
              >
                <GitCompareArrows size={11} />
                Compare with previous run
              </Link>
            )}
            {shouldShowCompareControl(view.status) && <DownloadJunitButton runId={view.id} />}
            {/* BK-39 — Finish affordance: the positive close (member+, running
                only). Sits beside Abort; primary/accent variant (Abort is danger). */}
            {showFinish && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="runner-finish-button"
                onClick={openFinishModal}
              >
                <Flag size={11} />
                Finish run
              </Button>
            )}
            {/* BK-36 — Abort affordance: member+ only, and only while the run is
                still running (hidden on closed runs per the design spec). */}
            {showAbort && (
              <Button
                type="button"
                variant="danger"
                size="sm"
                data-testid="runner-abort-button"
                onClick={openModal}
              >
                <Square size={11} />
                Abort
              </Button>
            )}
          </div>
        </div>
      </div>

      <CiContextRow
        run={view}
        repositoryUrl={repositoryUrl}
        canConfigureRepository={canConfigureRepository}
        settingsHref={`/projects/${projectSlug}/settings`}
      />

      {/* progress bar: a track + accent fill, with a mono "{pct}% complete" label
          and "{done}/{total} steps" count. At creation this reads 0%. */}
      <div className="flex flex-shrink-0 items-center border-b border-stroke-1 px-4 py-2">
        <div
          data-testid="runner-progress"
          data-pct={pct}
          className="mx-auto flex w-full max-w-[820px] items-center gap-3"
        >
          <div className="h-2 flex-1 overflow-hidden rounded-2 border border-stroke-2 bg-surface-2">
            <div
              className="h-full rounded-2 bg-accent transition-[width]"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-2xs font-medium text-fg-2">
            {pct}
            % complete
          </span>
          <span className="shrink-0 font-mono text-2xs text-fg-4">
            {done}
            /
            {total}
            {' '}
            steps
          </span>
        </div>
      </div>

      {/* BK-36 — abort reason: shown on an aborted run only (full text, plain),
          directly under the status. Non-aborted runs render no reason field. */}
      {view.status === 'aborted' && view.abort_reason && (
        <div className="flex flex-shrink-0 items-start border-b border-stroke-1 bg-surface-2 px-4 py-2">
          <div
            data-testid="runner-abort-reason"
            className="mx-auto flex w-full max-w-[820px] items-baseline gap-2"
          >
            <span className="shrink-0 font-mono text-2xs font-medium uppercase tracking-wider text-signal-fail">
              Abort reason
            </span>
            <span className="min-w-0 break-words text-xs text-fg-1">
              {view.abort_reason}
            </span>
          </div>
        </div>
      )}

      {/* BK-39 — final verdict: shown on a finished run only (passed | failed),
          mirroring the abort-reason block. The status chip already carries the
          verdict; this adds the explicit finish time, tinted with the verdict
          token color. */}
      {(view.status === 'passed' || view.status === 'failed') && (
        <div className="flex flex-shrink-0 items-start border-b border-stroke-1 bg-surface-2 px-4 py-2">
          <div
            data-testid="runner-final-verdict"
            data-verdict={view.status}
            className="mx-auto flex w-full max-w-[820px] items-baseline gap-2"
          >
            <span
              className={`shrink-0 font-mono text-2xs font-medium uppercase tracking-wider ${view.status === 'passed' ? 'text-signal-pass' : 'text-signal-fail'}`}
            >
              Final verdict
            </span>
            <span
              className={`shrink-0 text-xs font-medium ${view.status === 'passed' ? 'text-signal-pass' : 'text-signal-fail'}`}
            >
              {view.status === 'passed' ? 'Passed' : 'Failed'}
            </span>
            {view.finished_at && (
              <span className="min-w-0 break-words font-mono text-2xs text-fg-3">
                finished
                {' '}
                {formatFinishedAt(view.finished_at)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* BK-222 — reporter + evidence links of a submitted (automated) run. */}
      <RunSubmissionProvenance
        executorName={view.executor_name}
        evidenceUrls={view.evidence_urls}
        executorMode={view.executor_mode}
        report={view.report}
        waitingForFirstResult={view.status === 'running' && view.executor_mode !== 'human' && done === 0}
      />

      {/* BK-212 Slice 2 — linked-bug banner: the run context a bug
          notification's deep link lands on (AC1 "clicking it takes her to
          that bug with its run context"). Mirrors the abort-reason/
          final-verdict banners' chrome; only renders when `?bugId=` resolved
          to a bug that actually belongs to THIS run (page.tsx). */}
      {linkedBug && (
        <div className="flex flex-shrink-0 items-start border-b border-stroke-1 bg-surface-2 px-4 py-2">
          <div
            data-testid="runner-linked-bug-banner"
            className="mx-auto flex w-full max-w-[820px] flex-wrap items-center gap-2"
          >
            <Bug size={13} className="shrink-0 text-fg-3" />
            <span className="shrink-0 font-mono text-2xs font-medium uppercase tracking-wider text-fg-3">
              Linked bug
            </span>
            <span data-testid="runner-linked-bug-title" className="min-w-0 flex-1 truncate text-xs font-medium text-fg-0">
              {linkedBug.title}
            </span>
            <span className="status-chip" data-status={linkedBug.severityToken}>{linkedBug.severityLabel}</span>
            <span className="status-chip" data-status={linkedBug.statusToken}>{linkedBug.statusLabel}</span>
          </div>
        </div>
      )}

      {/* ordered snapshot chain — a pending checklist. Centered max-width column,
          aligned with the header content. */}
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[820px] flex-col gap-3">
          {view.atcs.map((atc) => {
            const atcVerdict = resolveAtcVerdictBadge(atc.status);
            return (
              <div
                key={atc.id}
                data-testid={`runner-atc-${atc.position}`}
                className="card flex flex-col gap-3 p-3"
              >
                {/* ATC header — position chip + title + verdict badge. BK-35
                    (Q1): the badge reads "Unrun" while any sibling step is
                    still pending — it never guesses a premature verdict. */}
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-1 border border-stroke-2 bg-surface-2 font-mono text-2xs font-medium text-fg-3">
                    {String(atc.position).padStart(2, '0')}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-fg-1">
                    {atc.atc_title}
                  </span>
                  <span
                    data-testid={`runner-atc-verdict-${atc.position}`}
                    className="status-chip"
                    data-status={atcVerdict.token}
                  >
                    {atcVerdict.label}
                  </span>
                </div>

                {/* step checklist — ChainedAtcCard <ol> anatomy + a per-step status
                    dot so the pending state is visible. BK-35 adds, per step: the
                    recorded note/evidence link (once set), member+ mark controls
                    (Q4 — structurally absent for a viewer), the closed-run guard
                    copy (Q2), and the inline note/evidence confirmation form. */}
                <ol
                  data-testid={`runner-steps-${atc.position}`}
                  className="m-0 flex list-none flex-col overflow-hidden rounded-2 border border-stroke-2 bg-surface-2 p-0"
                >
                  {atc.steps.map((s, i) => {
                    const markState = resolveStepMarkControlState({
                      canMark,
                      runStatus: view.status,
                      stepStatus: s.status,
                    });
                    const isMarkFormOpen = markStepId === s.id;
                    // BK-212 Slice 2 — this is the step the linked bug (if
                    // any) was filed against; highlighted + the scroll target
                    // of the effect above.
                    const isLinkedBugStep = linkedBug?.runStepId === s.id;
                    const isCursorStep = cursorStepId === s.id;

                    return (
                      <li
                        key={s.id}
                        ref={(el) => {
                          if (el) { stepRefs.current.set(s.id, el); }
                          else { stepRefs.current.delete(s.id); }
                        }}
                        data-testid={`runner-step-${atc.position}-${s.position}`}
                        data-step-id={s.id}
                        data-linked-bug={isLinkedBugStep ? 'true' : undefined}
                        data-cursor={isCursorStep ? 'true' : undefined}
                        aria-current={isCursorStep ? 'step' : undefined}
                        tabIndex={isCursorStep ? 0 : -1}
                        onClick={() => setCursorStepId(s.id)}
                        className={`grid grid-cols-[28px_1fr] items-stretch outline-none ${i === 0 ? '' : 'border-t border-stroke-1'} ${isCursorStep ? 'bg-surface-3 shadow-[inset_3px_0_0_var(--accent)]' : ''} ${isLinkedBugStep ? 'ring-2 ring-inset ring-accent' : ''}`}
                      >
                        <span className={`inline-flex items-center justify-center border-r border-stroke-1 font-mono text-xs font-medium ${isCursorStep ? 'text-accent' : 'text-fg-3'}`}>
                          {String(s.position).padStart(2, '0')}
                        </span>
                        <div className="flex flex-col gap-2 px-3 py-2">
                          <div className="flex items-start gap-2">
                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                              <span className="break-words text-[13px] text-fg-1">{s.content}</span>
                              {s.input_data != null && s.input_data !== '' && (
                                <span className="break-words font-mono text-2xs text-fg-3">
                                  input:
                                  {' '}
                                  {s.input_data}
                                </span>
                              )}
                              {s.expected != null && s.expected !== '' && (
                                <span className="break-words font-mono text-2xs text-fg-3">
                                  expected:
                                  {' '}
                                  {s.expected}
                                </span>
                              )}
                              {s.note != null && s.note !== '' && (
                                <span
                                  data-testid={`runner-step-note-${atc.position}-${s.position}`}
                                  className="break-words font-mono text-2xs text-fg-3"
                                >
                                  note:
                                  {' '}
                                  {s.note}
                                </span>
                              )}
                              {s.evidence_url != null && s.evidence_url !== '' && (
                                <span
                                  data-testid={`runner-step-evidence-${atc.position}-${s.position}`}
                                  className="break-words font-mono text-2xs text-fg-3"
                                >
                                  evidence:
                                  {' '}
                                  {isEvidenceLinkOpenable(s.evidence_url)
                                    ? (
                                        <a
                                          href={s.evidence_url}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="underline hover:text-fg-1"
                                        >
                                          {s.evidence_url}
                                        </a>
                                      )
                                    : s.evidence_url}
                                </span>
                              )}
                            </div>
                            {isCursorStep && (
                              <span data-testid="runner-step-cursor-hint" className="mt-0.5 shrink-0 whitespace-nowrap font-mono text-2xs text-fg-3">← now</span>
                            )}
                            <span className="dot mt-1 shrink-0" data-status={resolveStatusDotToken(s.status)} />
                          </div>

                          {/* BK-35 (Q4/AC6/Q7) — always-enabled Pass/Fail/Block
                              toggles, member+ only, only while the run is
                              running. Re-marking is allowed: the currently
                              recorded result (if any) shows as the pressed
                              button, it never disables the other two. */}
                          {markState.showControls && (
                            <div
                              data-testid={`runner-step-mark-controls-${atc.position}-${s.position}`}
                              className="flex items-center gap-1.5"
                            >
                              <button
                                type="button"
                                data-testid={`runner-step-mark-pass-${atc.position}-${s.position}`}
                                aria-pressed={markState.pressed.passed}
                                onClick={() => openMarkForm(s, 'passed')}
                                className={`inline-flex items-center gap-1 rounded-1 border px-2 py-1 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                                  markState.pressed.passed
                                    ? 'border-signal-pass bg-signal-pass-bg text-signal-pass'
                                    : 'border-stroke-2 bg-surface-1 text-fg-2 hover:border-stroke-3 hover:text-fg-1'
                                }`}
                              >
                                <Check size={11} />
                                Pass
                                {isCursorStep && <span className="kbd ml-0.5">{VERDICT_KBD.passed}</span>}
                              </button>
                              <button
                                type="button"
                                data-testid={`runner-step-mark-fail-${atc.position}-${s.position}`}
                                aria-pressed={markState.pressed.failed}
                                onClick={() => openMarkForm(s, 'failed')}
                                className={`inline-flex items-center gap-1 rounded-1 border px-2 py-1 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                                  markState.pressed.failed
                                    ? 'border-signal-fail bg-signal-fail-bg text-signal-fail'
                                    : 'border-stroke-2 bg-surface-1 text-fg-2 hover:border-stroke-3 hover:text-fg-1'
                                }`}
                              >
                                <X size={11} />
                                Fail
                                {isCursorStep && <span className="kbd ml-0.5">{VERDICT_KBD.failed}</span>}
                              </button>
                              <button
                                type="button"
                                data-testid={`runner-step-mark-block-${atc.position}-${s.position}`}
                                aria-pressed={markState.pressed.blocked}
                                onClick={() => openMarkForm(s, 'blocked')}
                                className={`inline-flex items-center gap-1 rounded-1 border px-2 py-1 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                                  markState.pressed.blocked
                                    ? 'border-signal-blocked bg-signal-blocked-bg text-signal-blocked'
                                    : 'border-stroke-2 bg-surface-1 text-fg-2 hover:border-stroke-3 hover:text-fg-1'
                                }`}
                              >
                                <Ban size={11} />
                                Block
                                {isCursorStep && <span className="kbd ml-0.5">{VERDICT_KBD.blocked}</span>}
                              </button>
                            </div>
                          )}

                          {/* Q2 — a member+ caller whose run just closed (own
                              action or a concurrent one seen via Realtime)
                              gets the frozen guard copy in place of controls,
                              instead of them silently vanishing. */}
                          {markState.guardMessage && (
                            <p
                              data-testid={`runner-step-mark-guard-${atc.position}-${s.position}`}
                              className="m-0 text-2xs text-fg-4"
                            >
                              {markState.guardMessage}
                            </p>
                          )}

                          {/* BK-593 — Attach control + the step's evidence images.
                              Independent of the mark form above. */}
                          <StepEvidence
                            runId={view.id}
                            stepId={s.id}
                            runStatus={view.status}
                            canAttach={canAttach}
                            attachments={attachmentsByStep[s.id] ?? []}
                            currentUserId={currentUserId}
                            onAdded={addAttachment}
                            onRemoved={removeAttachment}
                            testSuffix={`${atc.position}-${s.position}`}
                            registerPasteSink={registerPasteSink}
                          />

                          {/* BK-40 — "Report bug", member+ only, failed steps
                              only (ATP-N1). Deliberately NOT gated on run
                              status (unlike the mark controls above) — a
                              failure stays reportable after the run closes. */}
                          {shouldShowReportBugButton({ canReportBug, stepStatus: s.status }) && (
                            <div data-testid={`runner-step-report-bug-${atc.position}-${s.position}`}>
                              <Button
                                type="button"
                                variant="default"
                                size="sm"
                                data-testid={`runner-step-report-bug-button-${atc.position}-${s.position}`}
                                onClick={() => setBugDialogStepId(s.id)}
                              >
                                <Bug size={11} />
                                Report bug
                              </Button>
                            </div>
                          )}

                          {/* Inline note/evidence confirmation — mirrors the
                              abort textarea styling, scoped to this one step. */}
                          {isMarkFormOpen && (
                            <div
                              data-testid={`runner-step-mark-form-${atc.position}-${s.position}`}
                              onKeyDown={onMarkFormKeyDown}
                              className="flex flex-col gap-2 rounded-2 border border-stroke-2 bg-surface-1 p-2.5"
                            >
                              <div>
                                <label
                                  htmlFor={`mark-note-${s.id}`}
                                  className="mb-1 block text-2xs text-fg-2"
                                >
                                  Note (optional)
                                </label>
                                <textarea
                                  id={`mark-note-${s.id}`}
                                  data-testid={`runner-step-mark-note-input-${atc.position}-${s.position}`}
                                  value={markNote}
                                  onChange={(e) => {
                                    setMarkNote(e.target.value);
                                    if (markError) { setMarkError(null); }
                                  }}
                                  maxLength={RUN_STEP_NOTE_MAX}
                                  rows={2}
                                  disabled={markSubmitting}
                                  placeholder="What did you observe?"
                                  className="w-full resize-none rounded-2 border border-stroke-2 bg-surface-2 px-2 py-1.5 text-xs text-fg-1 placeholder:text-fg-4 focus:border-accent focus:outline-none"
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor={`mark-evidence-${s.id}`}
                                  className="mb-1 block text-2xs text-fg-2"
                                >
                                  Evidence link (optional)
                                </label>
                                <input
                                  id={`mark-evidence-${s.id}`}
                                  data-testid={`runner-step-mark-evidence-input-${atc.position}-${s.position}`}
                                  type="text"
                                  value={markEvidenceUrl}
                                  onChange={(e) => {
                                    setMarkEvidenceUrl(e.target.value);
                                    if (markError) { setMarkError(null); }
                                  }}
                                  maxLength={RUN_STEP_EVIDENCE_URL_MAX}
                                  disabled={markSubmitting}
                                  placeholder="https://…"
                                  className="w-full rounded-2 border border-stroke-2 bg-surface-2 px-2 py-1.5 text-xs text-fg-1 placeholder:text-fg-4 focus:border-accent focus:outline-none"
                                />
                              </div>

                              {markError && (
                                <span
                                  data-testid={`runner-step-mark-error-${atc.position}-${s.position}`}
                                  className="text-2xs text-signal-fail"
                                >
                                  {markError}
                                </span>
                              )}

                              <div className="flex items-center gap-2">
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  data-testid={`runner-step-mark-confirm-${atc.position}-${s.position}`}
                                  onClick={() => { void handleMarkSubmit(); }}
                                  disabled={markSubmitting}
                                >
                                  {markSubmitting ? 'Marking…' : `Mark ${markStatus}`}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  data-testid={`runner-step-mark-cancel-${atc.position}-${s.position}`}
                                  onClick={closeMarkForm}
                                  disabled={markSubmitting}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            );
          })}
        </div>
      </div>

      {cursorStep && (
        <div className="flex flex-shrink-0 items-center border-t border-stroke-1 px-4 py-1.5">
          <p
            data-testid="runner-shortcut-legend"
            className="mx-auto m-0 flex w-full max-w-[820px] flex-wrap items-center gap-x-1 gap-y-1 text-2xs text-fg-3"
          >
            <span className="kbd">↑</span>
            <span className="kbd">↓</span>
            <span>step</span>
            {verdictKeysLive && (
              <>
                <span aria-hidden="true">·</span>
                <span className="kbd">P</span>
                <span>pass</span>
                <span aria-hidden="true">·</span>
                <span className="kbd">F</span>
                <span>fail</span>
                <span aria-hidden="true">·</span>
                <span className="kbd">B</span>
                <span>block</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="kbd">{modKey}</span>
            <span className="kbd">↵</span>
            <span>next step</span>
            {canAttach && view.status === 'running' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="kbd">{modKey}</span>
                <span className="kbd">V</span>
                <span>paste screenshot</span>
              </>
            )}
            {canReportBug && (
              <>
                <span aria-hidden="true">·</span>
                <span className="kbd">{modKey}</span>
                <span className="kbd">B</span>
                <span>bug</span>
              </>
            )}
          </p>
        </div>
      )}

      {/* BK-36 — abort confirmation modal. Plain overlay (no native <dialog> —
          those block the page). Reason textarea (≤500), live counter, AC-exact
          short-reason message, danger Confirm. */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          {...backdropDismissProps(closeModal)}
        >
          <div
            ref={abortPanelRef}
            data-testid="runner-abort-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Abort run"
            className="w-full max-w-[440px] rounded-3 border border-stroke-2 bg-surface-1 p-5"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-widest text-signal-fail">
              Abort run
            </div>

            <p className="m-0 mb-3 text-sm text-fg-1">
              This closes the run and skips every step not yet executed. Already
              recorded results are kept. Aborting is final.
            </p>

            <label htmlFor="runner-abort-reason-input" className="mb-1.5 block text-xs text-fg-2">
              Reason
            </label>
            <textarea
              id="runner-abort-reason-input"
              data-testid="runner-abort-reason-input"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (abortError) { setAbortError(null); }
              }}
              maxLength={ABORT_REASON_MAX}
              rows={3}
              disabled={submitting}
              placeholder="Why are you aborting this run?"
              className="w-full resize-none rounded-2 border border-stroke-2 bg-surface-2 px-2.5 py-2 text-sm text-fg-1 placeholder:text-fg-4 focus:border-accent focus:outline-none"
            />

            <div className="mt-1.5 flex items-center justify-between">
              {abortError
                ? (
                    <span data-testid="runner-abort-error" className="text-xs text-signal-fail">
                      {abortError}
                    </span>
                  )
                : <span />}
              <span data-testid="runner-abort-counter" className="shrink-0 font-mono text-2xs text-fg-4">
                {reason.length}
                {' / '}
                {ABORT_REASON_MAX}
              </span>
            </div>

            <div className="mt-4 flex items-center gap-2">
              <Button
                type="button"
                variant="danger"
                size="sm"
                data-testid="runner-abort-confirm"
                onClick={() => { void handleAbort(); }}
                disabled={submitting}
              >
                <Square size={11} />
                {submitting ? 'Aborting…' : 'Confirm abort'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="runner-abort-cancel"
                onClick={closeModal}
                disabled={submitting}
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* BK-39 — finish confirmation modal. Mirrors the abort overlay: a verdict
          selector (Pass | Fail, required), the pending-steps note, an error slot
          rendering server copy verbatim, and a primary Confirm gated on a pick. */}
      {finishModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          {...backdropDismissProps(closeFinishModal)}
        >
          <div
            ref={finishPanelRef}
            data-testid="runner-finish-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Finish run"
            className="w-full max-w-[440px] rounded-3 border border-stroke-2 bg-surface-1 p-5"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-widest text-accent">
              Finish run
            </div>

            <p className="m-0 mb-3 text-sm text-fg-1">
              This closes the run with a final verdict. Already recorded results
              are kept. Finishing is final.
            </p>

            <span id="finish-verdict-label" className="mb-1.5 block text-xs text-fg-2">
              Verdict
            </span>
            <div role="group" aria-labelledby="finish-verdict-label" className="flex items-center gap-2">
              <button
                type="button"
                data-testid="runner-finish-verdict-passed"
                aria-pressed={selectedVerdict === 'passed'}
                aria-describedby={passVerdictBlocked ? 'finish-pass-unavailable' : undefined}
                disabled={submitting || passVerdictBlocked}
                onClick={() => {
                  setVerdict('passed');
                  if (finishError) { setFinishError(null); }
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-2 border px-3 py-2 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                  selectedVerdict === 'passed'
                    ? 'border-signal-pass bg-signal-pass-bg text-signal-pass'
                    : 'border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:text-fg-1'
                }`}
              >
                <Check size={13} />
                Pass
              </button>
              <button
                type="button"
                data-testid="runner-finish-verdict-failed"
                aria-pressed={verdict === 'failed'}
                disabled={submitting}
                onClick={() => {
                  setVerdict('failed');
                  if (finishError) { setFinishError(null); }
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-2 border px-3 py-2 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                  verdict === 'failed'
                    ? 'border-signal-fail bg-signal-fail-bg text-signal-fail'
                    : 'border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:text-fg-1'
                }`}
              >
                <X size={13} />
                Fail
              </button>
            </div>

            {passVerdictBlocked
              ? (
                  <p id="finish-pass-unavailable" data-testid="runner-finish-pass-unavailable" className="m-0 mt-2 text-xs text-fg-3">
                    {FINISH_VERDICT_CONTRADICTS_RESULTS_MESSAGE}
                  </p>
                )
              : !verdict && (
                  <p data-testid="runner-finish-hint" className="m-0 mt-2 text-xs text-fg-3">
                    Select Pass or Fail to finish the run.
                  </p>
                )}

            {pendingSteps > 0 && (
              <p
                data-testid="runner-finish-pending-note"
                className="m-0 mt-2.5 text-xs text-fg-3"
              >
                {pendingSteps}
                {' '}
                pending step
                {pendingSteps === 1 ? '' : 's'}
                {' '}
                will be marked skipped.
              </p>
            )}

            {finishError && (
              <div className="mt-2.5">
                <span data-testid="runner-finish-error" className="text-xs text-signal-fail">
                  {finishError}
                </span>
              </div>
            )}

            <div className="mt-4 flex items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="runner-finish-confirm"
                onClick={() => { void handleFinish(); }}
                disabled={submitting || !selectedVerdict}
              >
                <Flag size={11} />
                {submitting ? 'Finishing…' : 'Finish run'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="runner-finish-cancel"
                onClick={closeFinishModal}
                disabled={submitting}
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* BK-40 — "Report bug" dialog, a fourth centered modal in the same
          Abort/Finish family (Technical Decision 9). Keyed by step id so
          switching which step's dialog is open remounts BugFormDialog fresh
          (its own internal field state resets) rather than carrying over a
          previous step's edits. */}
      {bugDialogStep && bugPrefill && (
        <BugFormDialog
          key={bugDialogStep.step.id}
          open
          onClose={() => {
            setBugDialogStepId(null);
            if (cursorStepId) { stepRefs.current.get(cursorStepId)?.focus({ preventScroll: true }); }
          }}
          onCreated={() => toast.success('Bug filed')}
          context={{
            mode: 'run-linked',
            runStepId: bugDialogStep.step.id,
            // BK-594 — where the drawer's image uploads are counted before
            // the defect exists; the filing re-checks it against the run.
            projectId: view.project_id,
            // The failing step's OWN ATC module — not the run-level
            // chain-position-1 snapshot, which is wrong for any Test chain
            // spanning more than one module. Falls back to the snapshot only
            // when the per-ATC lookup has no entry (e.g. the ATC's own row
            // was deleted after the run started).
            moduleLabel: atcModuleNames[bugDialogStep.atc.atc_id] ?? view.module_name ?? '—',
          }}
          initialTitle={bugPrefill.title}
          initialSeverity={bugPrefill.severity}
          initialStepsToReproduce={bugPrefill.stepsToReproduce}
          initialEvidenceUrls={bugPrefill.evidenceUrls}
        />
      )}
    </div>
  );
}
