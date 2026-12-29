'use client';

import { revalidateAfterArchiveChange } from '@app/(app)/atcs/actions';
import { Button } from '@components/ui/button';
import { RESTORE_USER_STORY_FAILURE_COPY, restoreUserStoryToast } from '@lib/modules/restore-copy';
import { restoreUserStory } from '@lib/user-stories/restore-client';
import { ArchiveRestore, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

interface RestoreUserStoryDialogProps {
  storyId: string
  storyTitle: string
  onRestored: () => void
  onCancel: () => void
}

export function RestoreUserStoryDialog({ storyId, storyTitle, onRestored, onCancel }: RestoreUserStoryDialogProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onConfirm = async () => {
    setSubmitting(true);
    setFailure(null);
    const result = await restoreUserStory(storyId);
    if (!result.ok) {
      setFailure(result.errorMessage);
      setSubmitting(false);
      return;
    }
    await revalidateAfterArchiveChange().catch(() => {});
    toast.success(restoreUserStoryToast(result.restored));
    router.refresh();
    onRestored();
  };

  return (
    <div
      data-testid="restore-user-story-dialog"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-widest text-fg-3">
        Restore user story
      </div>

      <p className="m-0 mb-2 text-sm text-fg-1">
        Restore
        {' '}
        <span className="font-semibold text-fg-0">{storyTitle}</span>
        ?
      </p>

      <p className="m-0 mb-4 text-xs text-fg-3">
        The acceptance criteria and ATCs its removal took down come back with it.
        Anything archived on its own before that stays archived.
      </p>

      {failure !== null && (
        <div role="alert" data-testid="restore-user-story-error" className="mb-3 text-xs text-signal-fail">
          <p className="m-0 font-semibold">{RESTORE_USER_STORY_FAILURE_COPY}</p>
          <p className="m-0 mt-1 text-fg-2">{failure}</p>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="button"
          data-testid="restore-user-story-confirm"
          variant="primary"
          size="sm"
          onClick={() => { void onConfirm(); }}
          disabled={submitting}
        >
          {failure !== null && !submitting ? <RefreshCw size={13} aria-hidden /> : <ArchiveRestore size={13} aria-hidden />}
          {submitting ? 'Restoring…' : failure !== null ? 'Retry' : 'Restore story'}
        </Button>
        <Button
          type="button"
          data-testid="restore-user-story-cancel"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
