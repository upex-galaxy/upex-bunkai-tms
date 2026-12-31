'use client';

import { revalidateAfterAtcBulkEdit } from '@app/(app)/atcs/actions';
import { Button } from '@components/ui/button';
import { Select } from '@components/ui/select';
import { moduleBreadcrumb } from '@lib/tree';
import { moveUserStory, previewUserStoryMove } from '@lib/user-stories/move-client';
import { moveCountSentence, userStoryMovedToast } from '@lib/user-stories/move-copy';
import { ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

interface MoveUserStoryDialogProps {
  storyId: string
  storyTitle: string
  currentModuleId: string
  modules: { id: string, name: string, parent_module_id: string | null }[]
  onMoved: (destinationId: string) => void
  onPendingChange: (pending: boolean) => void
  onCancel: () => void
}

export function MoveUserStoryDialog({ storyId, storyTitle, currentModuleId, modules, onMoved, onPendingChange, onCancel }: MoveUserStoryDialogProps) {
  const router = useRouter();
  const [targetId, setTargetId] = useState('');
  const [counting, setCounting] = useState(false);
  const [countText, setCountText] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestTargetRef = useRef('');

  const options = useMemo(() => modules
    .filter(m => m.id !== currentModuleId)
    .map(m => ({ id: m.id, label: moduleBreadcrumb(modules, m.id).join(' / ') }))
    .sort((a, b) => a.label.localeCompare(b.label)), [modules, currentModuleId]);

  const destination = options.find(o => o.id === targetId);
  const isValid = destination !== undefined && !counting && !submitting;

  const onPick = async (moduleId: string) => {
    latestTargetRef.current = moduleId;
    setTargetId(moduleId);
    setError(null);
    setCountText(null);
    setCounting(true);
    const result = await previewUserStoryMove(storyId, moduleId);
    if (latestTargetRef.current !== moduleId) { return; }
    setCounting(false);
    if (result.ok) { setCountText(moveCountSentence(result.move)); }
    else { setError(result.errorMessage); }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) { return; }
    setSubmitting(true);
    onPendingChange(true);
    setError(null);
    const result = await moveUserStory(storyId, destination.id);
    if (!result.ok) {
      setError(result.errorMessage);
      setSubmitting(false);
      onPendingChange(false);
      return;
    }
    await revalidateAfterAtcBulkEdit().catch(() => {});
    toast.success(userStoryMovedToast(storyTitle, destination.label, result.move));
    router.refresh();
    onPendingChange(false);
    onMoved(destination.id);
  };

  return (
    <form
      onSubmit={(e) => { void onSubmit(e); }}
      data-testid="move-user-story-form"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div className="mb-4">
        <div className="mb-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-accent">
          Move user story
        </div>
        <p className="m-0 break-words text-xs text-fg-3">
          Move
          {' '}
          <span className="font-medium text-fg-1">{storyTitle}</span>
          {' '}
          to another module, with its acceptance criteria and ATCs.
        </p>
      </div>

      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Destination
        </span>
        <Select
          data-testid="move-user-story-target"
          value={targetId}
          disabled={options.length === 0 || submitting}
          onChange={(e) => { void onPick(e.target.value); }}
          className="flex w-full"
        >
          <option value="" disabled>
            {options.length === 0 ? 'No valid destinations' : 'Choose a destination…'}
          </option>
          {options.map(o => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </Select>
      </label>

      <p role="status" data-testid="move-user-story-count" className="m-0 mb-3 text-xs text-fg-3 empty:hidden">
        {counting ? 'Counting ATCs…' : countText}
      </p>

      {error !== null && (
        <p role="alert" data-testid="move-user-story-error" className="m-0 mb-3 break-words text-xs text-signal-fail">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="submit"
          data-testid="move-user-story-submit"
          variant="primary"
          size="sm"
          disabled={!isValid}
        >
          {submitting ? 'Moving…' : 'Move user story'}
          <ArrowRight size={13} aria-hidden />
        </Button>
        <Button
          type="button"
          data-testid="move-user-story-cancel"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
