'use client';

import type { DuplicatedTestPlan } from '@lib/test-plans/duplicate';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Textarea } from '@components/ui/textarea';
import { leftOutMessage } from '@lib/test-plans/duplicate';
import {
  normalizeTestPlanText,
  TEST_PLAN_DESCRIPTION_MAX,
  TEST_PLAN_GOAL_MAX,
  TEST_PLAN_NAME_LENGTH_MESSAGE,
  TEST_PLAN_NAME_MAX,
} from '@lib/test-plans/validation';
import { ArrowRight, Files } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

// BK-202 — the create AND edit form for a Test Plan.
//
// The sibling Milestone entity ships two near-identical components
// (CreateMilestoneForm / EditMilestoneForm) because its two paths genuinely
// diverge: the target-date bounds fire on create but only conditionally on
// edit. Test Plans have no now()-relative field, so create and edit share one
// rulebook exactly — same three fields, same lengths, same normalization,
// same uniqueness rule (ratified T5). Two copies of that would be duplication
// with no behavioural difference to justify it, so this is one component with
// a `mode`.

type TestPlanFormMode = 'create' | 'edit' | 'duplicate';

const MODE_COPY: Record<TestPlanFormMode, { testIdPrefix: string, title: string, verb: string, gerund: string, submit: string, submitting: string, missing: string }> = {
  create: {
    testIdPrefix: 'create-test-plan',
    title: 'New test plan',
    verb: 'create',
    gerund: 'Creating',
    submit: 'Create plan',
    submitting: 'Creating…',
    missing: 'This project no longer exists.',
  },
  edit: {
    testIdPrefix: 'edit-test-plan',
    title: 'Edit plan details',
    verb: 'save',
    gerund: 'Editing',
    submit: 'Save changes',
    submitting: 'Saving…',
    missing: 'This test plan no longer exists.',
  },
  duplicate: {
    testIdPrefix: 'duplicate-test-plan',
    title: 'Duplicate test plan',
    verb: 'duplicate',
    gerund: 'Duplicating',
    submit: 'Duplicate plan',
    submitting: 'Duplicating…',
    missing: 'This test plan no longer exists.',
  },
};

interface ApiErrorBody {
  error?: {
    code?: string
    message?: string
    details?: { reason?: string }
  }
}

interface TestPlanFormProps {
  mode: TestPlanFormMode
  // create: the project UUID, resolved server-side so the form never guesses
  // which project it operates in. edit and duplicate: the plan UUID.
  targetId: string
  sourceName?: string
  initialName?: string
  initialDescription?: string
  initialGoal?: string
  // Invoked after a successful write so the host can close the form.
  onSaved?: () => void
  onDuplicated?: (result: DuplicatedTestPlan) => void
  onPendingChange?: (pending: boolean) => void
  // Invoked when the user dismisses the form.
  onCancel?: () => void
}

// Maps the backend's hybrid error model (house `code` + granular
// `details.reason`) to a single human-friendly message shown inline. Reason
// wins when present; otherwise we branch on the top-level code. Copy is the
// ratified wording (BK-202 Technical Question 1), which the API returns
// verbatim — this switch exists so a `reason` we know about renders the same
// string even if a future envelope trims the message.
function friendlyError(body: ApiErrorBody, mode: TestPlanFormMode): string {
  switch (body.error?.details?.reason) {
    case 'test_plan_name_length':
      return `Name must be between 1 and ${TEST_PLAN_NAME_MAX} characters.`;
    case 'test_plan_description_length':
      return `Description must be ${TEST_PLAN_DESCRIPTION_MAX} characters or fewer.`;
    case 'test_plan_goal_length':
      return `Goal must be ${TEST_PLAN_GOAL_MAX} characters or fewer.`;
    case 'test_plan_name_taken':
      return 'A test plan with this name already exists.';
    case 'test_plan_not_open':
      return 'This test plan is closed and can no longer be edited.';
    case 'not_a_member':
      return 'You do not have permission in this project.';
    case 'forbidden_role':
      return `${MODE_COPY[mode].gerund} test plans requires the member role or higher.`;
    case 'not_found':
      return MODE_COPY[mode].missing;
  }
  switch (body.error?.code) {
    case 'unauthorized':
      return 'Your session expired — sign in again.';
    case 'bad_request':
      return `Could not ${MODE_COPY[mode].verb} the test plan — check your input.`;
    default:
      return body.error?.message ?? `Could not ${MODE_COPY[mode].verb} the test plan.`;
  }
}

export function TestPlanForm({
  mode,
  targetId,
  sourceName = '',
  initialName = '',
  initialDescription = '',
  initialGoal = '',
  onSaved,
  onDuplicated,
  onPendingChange,
  onCancel,
}: TestPlanFormProps) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [goal, setGoal] = useState(initialGoal);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const nameRef = useRef<HTMLInputElement>(null);
  const isDuplicate = mode === 'duplicate';
  const { testIdPrefix, title, submit, submitting: submittingLabel } = MODE_COPY[mode];

  useEffect(() => {
    if (isDuplicate) { nameRef.current?.select(); }
  }, [isDuplicate]);

  const onEdited = () => {
    setError(null);
    setIdempotencyKey(crypto.randomUUID());
  };

  // Mirror the server rules so the button doesn't enable for input the API
  // will reject — avoids a submit-and-fail round-trip. Collapse-then-trim
  // mirrors the RPC's own normalization. Uniqueness is deliberately NOT
  // pre-checked here: the database index is the only correct arbiter, and a
  // client-side guess would be wrong the moment a second person is typing.
  const normalizedName = normalizeTestPlanText(name);
  const normalizedGoal = normalizeTestPlanText(goal);
  const nameTooLong = normalizedName.length > TEST_PLAN_NAME_MAX;
  const descriptionTooLong = description.length > TEST_PLAN_DESCRIPTION_MAX;
  const goalTooLong = normalizedGoal.length > TEST_PLAN_GOAL_MAX;
  const isValid = normalizedName.length >= 1 && !nameTooLong && !descriptionTooLong && !goalTooLong && !submitting;

  const duplicate = async () => {
    setSubmitting(true);
    setError(null);
    onPendingChange?.(true);
    try {
      const response = await fetch(`/api/v1/test-plans/${targetId}/duplicate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ name: normalizedName, description, goal: normalizedGoal }),
      });
      if (!response.ok) {
        setError(friendlyError((await response.json().catch(() => ({}))) as ApiErrorBody, mode));
        return;
      }
      const result = await response.json() as DuplicatedTestPlan;
      toast.success(`Created “${result.test_plan.name}”`, { description: leftOutMessage(result.left_out_count) });
      onDuplicated?.(result);
    }
    catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
    }
    finally {
      setSubmitting(false);
      onPendingChange?.(false);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) { return; }
    if (isDuplicate) {
      await duplicate();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(
        mode === 'create' ? `/api/v1/projects/${targetId}/test-plans` : `/api/v1/test-plans/${targetId}`,
        {
          method: mode === 'create' ? 'POST' : 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: normalizedName, description, goal: normalizedGoal }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
        setError(friendlyError(body, mode));
        setSubmitting(false);
        return;
      }
      if (mode === 'create') {
        toast.success(`Created “${normalizedName}”`);
        setName('');
        setDescription('');
        setGoal('');
      }
      else {
        toast.success('Test plan details updated');
      }
      // Reset before handing control back. Both current hosts unmount the form
      // in `onSaved`, so this is not observable today — but a host that keeps
      // it mounted would otherwise inherit a permanently disabled submit.
      setSubmitting(false);
      // Refresh the Server Component so the list / detail picks up the write.
      router.refresh();
      onSaved?.();
    }
    catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => { void onSubmit(e); }}
      data-testid={`${testIdPrefix}-form`}
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div className="mb-4">
        <div className="mb-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-accent">
          {title}
        </div>
        {isDuplicate
          ? (
              <p className="m-0 break-words text-xs text-fg-3">
                Copies the Tests of
                {' '}
                <span className="font-medium text-fg-1">{sourceName}</span>
                {' '}
                into a new open plan. Archived Tests, the verdict, the summary and milestones are not copied.
              </p>
            )
          : (
              <p className="m-0 text-xs text-fg-3">
                A named scope a testing cycle runs against, e.g. "Release 2.4 regression".
              </p>
            )}
      </div>

      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Name
        </span>
        <Input
          ref={nameRef}
          autoFocus
          data-testid={`${testIdPrefix}-name`}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            onEdited();
          }}
          placeholder="e.g. Release 2.4 regression"
          className="h-9 text-sm"
        />
        {nameTooLong || (isDuplicate && normalizedName.length === 0)
          ? (
              <span className="mt-1 block text-xs text-signal-fail" data-testid={`${testIdPrefix}-name-hint`}>
                {isDuplicate ? TEST_PLAN_NAME_LENGTH_MESSAGE : `Name must be ${TEST_PLAN_NAME_MAX} characters or fewer.`}
              </span>
            )
          : (
              <span className="mt-1 block text-xs text-fg-3">
                Must be unique within this project (case-insensitive).
              </span>
            )}
      </label>

      <label className="mb-4 block">
        <span className="mb-1.5 flex items-center justify-between text-xs font-medium text-fg-2">
          <span>
            Description
            {' '}
            <span className="font-normal text-fg-3">(optional)</span>
          </span>
          <span className="font-mono text-2xs text-fg-3" data-testid={`${testIdPrefix}-description-counter`}>
            {description.length}
            /
            {TEST_PLAN_DESCRIPTION_MAX}
          </span>
        </span>
        <Textarea
          data-testid={`${testIdPrefix}-description`}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            onEdited();
          }}
          placeholder="What this plan covers and when it should run"
          rows={3}
        />
        {descriptionTooLong && (
          <span className="mt-1 block text-xs text-signal-fail" data-testid={`${testIdPrefix}-description-hint`}>
            Description must be
            {' '}
            {TEST_PLAN_DESCRIPTION_MAX}
            {' '}
            characters or fewer.
          </span>
        )}
      </label>

      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Goal / release label
          {' '}
          <span className="font-normal text-fg-3">(optional)</span>
        </span>
        <Input
          data-testid={`${testIdPrefix}-goal`}
          value={goal}
          onChange={(e) => {
            setGoal(e.target.value);
            onEdited();
          }}
          placeholder="Release 2.4"
          className="h-9 w-[220px] font-mono text-sm"
        />
        {goalTooLong && (
          <span className="mt-1 block text-xs text-signal-fail" data-testid={`${testIdPrefix}-goal-hint`}>
            Goal must be
            {' '}
            {TEST_PLAN_GOAL_MAX}
            {' '}
            characters or fewer.
          </span>
        )}
      </label>

      {error && (
        <p className="mb-3 text-xs text-signal-fail" data-testid={`${testIdPrefix}-error`} role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="submit"
          data-testid={`${testIdPrefix}-submit`}
          variant="primary"
          size="sm"
          disabled={!isValid}
        >
          {isDuplicate && <Files size={13} aria-hidden />}
          {submitting ? submittingLabel : submit}
          {!isDuplicate && <ArrowRight size={13} />}
        </Button>
        {onCancel && (
          <Button
            type="button"
            data-testid={`${testIdPrefix}-cancel`}
            variant="ghost"
            size="sm"
            onClick={onCancel}
            disabled={submitting}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
