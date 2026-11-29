'use client';

import type { ChangeEvent, ReactNode } from 'react';
import { useWorkbench } from '@app/(app)/projects/[projectSlug]/workbench-context';
import { TraceabilityChainSkeleton } from '@components/traceability/TraceabilityChainView';
import { Select } from '@components/ui/select';
import { resolveStoryScope, storyPickerGroups, traceabilityHref, visibleStoryGroups } from '@lib/traceability/story-picker';
import { FileText } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition } from 'react';

export const NO_STORIES_TITLE = 'No user stories yet';
export const NO_STORIES_BODY = 'This project has no user stories yet.';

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

  const [selected, setSelected] = useState(userStoryId ?? '');
  const [shownStoryId, setShownStoryId] = useState(userStoryId);
  if (shownStoryId !== userStoryId) {
    setShownStoryId(userStoryId);
    setSelected(userStoryId ?? '');
  }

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

  const listed = shown.some(group => group.stories.some(story => story.id === selected));

  const pick = (event: ChangeEvent<HTMLSelectElement>) => {
    const next = event.target.value;
    if (!next || next === selected) { return; }
    setSelected(next);
    startTransition(() => {
      router.push(traceabilityHref(projectSlug, { story: next, scope: activeScope }));
    });
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-4">
        <label htmlFor="traceability-story-picker" className="text-2xs font-medium uppercase tracking-[0.06em] text-fg-3">
          User story
        </label>
        <Select
          id="traceability-story-picker"
          data-testid="traceability-story-picker"
          value={listed ? selected : ''}
          onChange={pick}
          aria-busy={pending}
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
