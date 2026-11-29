'use client';

import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import { useWorkbench } from '@app/(app)/projects/[projectSlug]/workbench-context';
import { TraceabilityChainSkeleton } from '@components/traceability/TraceabilityChainView';
import { Select } from '@components/ui/select';
import { resolveStoryScope, storyPickerGroups, traceabilityHref, visibleStoryGroups } from '@lib/traceability/story-picker';
import { FileText } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from 'react';

export const NO_STORIES_TITLE = 'No user stories yet';
export const NO_STORIES_BODY = 'This project has no user stories yet.';
export const KEYBOARD_PICK_DELAY_MS = 700;
const KEY_TO_CHANGE_MS = 150;
const VALUE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

export interface TraceabilityStoryPickerProps {
  userStoryId: string | null
  scope: string | null
  children: ReactNode
}

export function TraceabilityStoryPicker({ userStoryId, scope, children }: TraceabilityStoryPickerProps) {
  const { tree, projectSlug } = useWorkbench();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const groups = useMemo(() => storyPickerGroups(tree), [tree]);
  const activeScope = resolveStoryScope(groups, scope);
  const shown = visibleStoryGroups(groups, activeScope);

  const [optimisticId, setOptimisticId] = useOptimistic(userStoryId);
  const [draft, setDraft] = useState<string | null>(null);
  const lastKeyAt = useRef(Number.NEGATIVE_INFINITY);
  const delayed = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (delayed.current) { clearTimeout(delayed.current); }
  }, []);

  if (groups.length === 0) {
    if (userStoryId) { return <>{children}</>; }
    return (
      <div data-testid="traceability-no-stories" className="flex flex-1 flex-col items-center gap-2 p-8 text-center">
        <FileText size={18} className="text-fg-3" />
        <span className="text-md font-semibold text-fg-1">{NO_STORIES_TITLE}</span>
        <span className="max-w-[46ch] text-sm text-fg-3">{NO_STORIES_BODY}</span>
      </div>
    );
  }

  const selected = draft ?? optimisticId ?? '';
  const listed = shown.some(group => group.stories.some(story => story.id === selected));

  const open = (next: string) => {
    if (delayed.current) {
      clearTimeout(delayed.current);
      delayed.current = null;
    }
    if (next === userStoryId) {
      setDraft(null);
      return;
    }
    startTransition(() => {
      setDraft(null);
      setOptimisticId(next);
      router.push(traceabilityHref(projectSlug, { story: next, scope: activeScope }));
    });
  };

  const pick = (event: ChangeEvent<HTMLSelectElement>) => {
    const next = event.target.value;
    if (!next) { return; }
    if (event.timeStamp - lastKeyAt.current > KEY_TO_CHANGE_MS) {
      open(next);
      return;
    }
    setDraft(next);
    if (delayed.current) { clearTimeout(delayed.current); }
    delayed.current = setTimeout(open, KEYBOARD_PICK_DELAY_MS, next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
    if (event.key === 'Enter') {
      lastKeyAt.current = Number.NEGATIVE_INFINITY;
      if (draft !== null) { open(draft); }
      return;
    }
    if (event.key.length === 1 || VALUE_KEYS.has(event.key)) {
      lastKeyAt.current = event.timeStamp;
    }
  };

  const onBlur = () => {
    if (draft !== null) { open(draft); }
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden" aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-3 px-4 pt-4">
        <label htmlFor="traceability-story-picker" className="text-2xs font-medium uppercase tracking-[0.06em] text-fg-3">
          User story
        </label>
        <Select
          id="traceability-story-picker"
          data-testid="traceability-story-picker"
          value={listed ? selected : ''}
          onChange={pick}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          className="flex w-[360px] max-w-full"
        >
          <option value="" disabled>Choose a user story</option>
          {shown.map(group => (
            <optgroup key={group.moduleId} label={group.label}>
              {group.stories.map(story => <option key={story.id} value={story.id}>{story.label}</option>)}
            </optgroup>
          ))}
        </Select>
      </div>
      {pending ? <TraceabilityChainSkeleton /> : children}
    </div>
  );
}
