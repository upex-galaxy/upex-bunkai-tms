'use client';

import { MarkdownEditor } from '@components/markdown/markdown-editor';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { byteLength } from '@lib/markdown/format';
import { MAX_STORY_DESCRIPTION_BYTES } from '@lib/user-stories/validation';
import { ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

interface ApiErrorBody {
  error?: {
    code?: string
    message?: string
    details?: { reason?: string }
  }
}

interface StorySeed {
  id: string
  title: string
  description: string | null
  external_id: string | null
}

interface UserStoryFormProps {
  // create: anchor the new story to this module. edit: omit and pass `story`.
  moduleId?: string
  story?: StorySeed
  onSaved?: () => void
  onCancel?: () => void
}

// Shared with the server-side guard so client gate and API reject at the same byte.
const MAX_BYTES = MAX_STORY_DESCRIPTION_BYTES;

function friendlyError(body: ApiErrorBody): string {
  switch (body.error?.details?.reason) {
    case 'title_required':
      return 'Title is required.';
    case 'title_too_short':
      return 'Title must be at least 3 characters.';
    case 'title_too_long':
      return 'Title must be at most 200 characters.';
    case 'external_id_invalid':
      return 'The Jira key must read as LETTERS-NUMBER, e.g. BK-42.';
    case 'external_id_duplicate':
      return 'This Jira issue is already linked to a story in this project.';
    case 'external_id_immutable':
      return 'The Jira link cannot be changed once set.';
    case 'description_too_long':
      return 'Description must be at most 50 KB.';
    case 'not_a_member':
      return 'You do not have permission in this project.';
    case 'forbidden_role':
      return 'Changing user stories requires the member role or higher.';
  }
  switch (body.error?.code) {
    case 'not_found':
      return 'This story no longer exists.';
    case 'unauthorized':
      return 'Your session expired — sign in again.';
    default:
      return body.error?.message ?? 'Could not save the story.';
  }
}

export function UserStoryForm({ moduleId, story, onSaved, onCancel }: UserStoryFormProps) {
  const router = useRouter();
  const isEdit = story !== undefined;
  const keyLocked = isEdit && (story?.external_id ?? null) !== null;

  const [title, setTitle] = useState(story?.title ?? '');
  const [description, setDescription] = useState(story?.description ?? '');
  const [externalId, setExternalId] = useState(story?.external_id ?? '');
  const [submitting, setSubmitting] = useState(false);
  // One Idempotency-Key per attempt (BK-667, ADR-0002): generated once, rotated
  // only after a refusal so a corrected retry is not a payload mismatch.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);

  const overCap = byteLength(description) > MAX_BYTES;
  // Mirror the server minimum (>= 3) so the button doesn't enable for a title
  // the API will reject — avoids a submit-and-fail round-trip.
  const trimmedTitle = title.trim();
  const titleTooShort = trimmedTitle.length > 0 && trimmedTitle.length < 3;
  const isValid = trimmedTitle.length >= 3 && !overCap && !submitting;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) { return; }
    setSubmitting(true);
    setError(null);
    try {
      const trimmedDescription = description.trim();
      const body: Record<string, unknown> = {
        title: title.trim(),
        description: trimmedDescription.length > 0 ? trimmedDescription : null,
      };
      // Only send the key when creating, or when editing a story that has none yet.
      if (!keyLocked) {
        body.external_id = externalId.trim().length > 0 ? externalId.trim() : null;
      }

      const url = isEdit ? `/api/v1/user-stories/${story?.id}` : `/api/v1/modules/${moduleId}/user-stories`;
      const response = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: {
          'content-type': 'application/json',
          // Create path only: the edit (PATCH) route does not take the header.
          ...(isEdit ? {} : { 'Idempotency-Key': idempotencyKey }),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => ({}))) as ApiErrorBody;
        setError(friendlyError(errorBody));
        setIdempotencyKey(crypto.randomUUID());
        setSubmitting(false);
        return;
      }
      toast.success(isEdit ? 'Story updated' : 'Story created');
      router.refresh();
      onSaved?.();
    }
    catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
      setIdempotencyKey(crypto.randomUUID());
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => { void onSubmit(e); }}
      data-testid="user-story-form"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div className="mb-4 font-mono text-xs font-semibold uppercase tracking-widest text-accent">
        {isEdit ? 'Edit user story' : 'New user story'}
      </div>

      <label className="mb-3 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">Title</span>
        <Input
          autoFocus
          data-testid="user-story-title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (error) { setError(null); }
          }}
          placeholder="Refund a paid order"
          className="h-9 text-sm"
        />
        {titleTooShort && (
          <span className="mt-1 block text-xs text-signal-fail" data-testid="user-story-title-hint">
            Title must be at least 3 characters.
          </span>
        )}
      </label>

      <label className="mb-3 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Description
          <span className="ml-2 font-normal text-fg-4">Markdown, optional</span>
        </span>
        <MarkdownEditor
          value={description}
          onChange={setDescription}
          maxBytes={MAX_BYTES}
          placeholder="Describe the story in Markdown."
          rows={6}
          testId="user-story-description"
        />
      </label>

      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Jira key
          <span className="ml-2 font-normal text-fg-4">optional, e.g. BK-42</span>
        </span>
        <Input
          data-testid="user-story-jira-key"
          value={externalId}
          disabled={keyLocked}
          onChange={(e) => {
            setExternalId(e.target.value);
            if (error) { setError(null); }
          }}
          placeholder="BK-42"
          className="h-9 font-mono text-sm"
        />
        {keyLocked && (
          <span className="mt-1 block text-xs text-fg-4">The Jira link is set and cannot be changed.</span>
        )}
      </label>

      {error && (
        <p className="mb-3 text-xs text-signal-fail" data-testid="user-story-error">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="submit"
          data-testid="user-story-submit"
          variant="primary"
          size="sm"
          disabled={!isValid}
        >
          {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Create story'}
          <ArrowRight size={13} />
        </Button>
        {onCancel && (
          <Button
            type="button"
            data-testid="user-story-cancel"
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
