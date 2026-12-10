'use client';

import type { TestBulkTagMode } from '@lib/tests/bulk-edit';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Select } from '@components/ui/select';
import { parseTestBulkTagInput, pluralTests, testBulkSelectionProblem, testBulkTagsProblem } from '@lib/tests/bulk-edit-input';
import { Pencil, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface TestBulkChange {
  mode: TestBulkTagMode
  tags: string[]
}

interface TestBulkEditBarProps {
  count: number
  hiddenCount: number
  onClear: () => void
  onReview: (change: TestBulkChange) => void
}

function hiddenNotice(hiddenCount: number, count: number): string {
  if (hiddenCount === 1) {
    return '1 selected Test is hidden by the current filters. The change applies to it too.';
  }
  const all = hiddenCount === count ? 'All ' : '';
  return `${all}${hiddenCount} selected Tests are hidden by the current filters. The change applies to them too.`;
}

export function TestBulkEditBar({ count, hiddenCount, onClear, onReview }: TestBulkEditBarProps) {
  const [mode, setMode] = useState<TestBulkTagMode>('add');
  const [tagText, setTagText] = useState('');

  const tags = parseTestBulkTagInput(tagText);
  const tagsProblem = tagText.trim() === '' ? null : testBulkTagsProblem(tags);
  const selectionProblem = testBulkSelectionProblem(count);
  const ready = tags.length > 0 && tagsProblem === null && selectionProblem === null;

  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    barRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const review = () => {
    if (!ready) { return; }
    onReview({ mode, tags });
  };

  return (
    <div className="border-b border-stroke-1 bg-surface-1 px-4 py-3">
      <div
        ref={barRef}
        data-testid="tests-bulk-bar"
        role="region"
        aria-label="Bulk edit the selected Tests"
        className="flex flex-wrap items-end gap-4 rounded-3 border border-accent bg-surface-2 p-3 shadow-card"
      >
        <div className="flex flex-col gap-1.5">
          <span className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Selected</span>
          <span data-testid="tests-bulk-selected" className="flex h-8 items-center text-sm text-fg-0">
            {pluralTests(count)}
          </span>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Action</span>
          <Select
            data-testid="tests-bulk-mode"
            value={mode}
            onChange={e => setMode(e.target.value as TestBulkTagMode)}
            className="min-w-[120px]"
          >
            <option value="add">Add tags</option>
            <option value="remove">Remove tags</option>
          </Select>
        </label>

        <label className="flex min-w-[220px] flex-1 flex-col gap-1.5">
          <span className="text-2xs font-semibold uppercase tracking-[0.04em] text-fg-2">Tags (comma separated)</span>
          <Input
            data-testid="tests-bulk-tags"
            value={tagText}
            onChange={e => setTagText(e.target.value)}
            placeholder="regression, smoke"
            aria-invalid={tagsProblem ? true : undefined}
            aria-describedby={tagsProblem ? 'tests-bulk-tags-problem' : undefined}
          />
        </label>

        <div className="ml-auto flex items-center gap-2">
          <Button type="button" size="sm" data-testid="tests-bulk-review" disabled={!ready} onClick={review}>
            <Pencil size={12} aria-hidden />
            Review change
          </Button>
          <Button type="button" variant="ghost" size="sm" data-testid="tests-bulk-clear" onClick={onClear}>
            <X size={12} aria-hidden />
            Clear selection
          </Button>
        </div>

        <div aria-live="polite" className="basis-full text-xs">
          {selectionProblem && (
            <p data-testid="tests-bulk-ceiling" className="m-0 text-signal-fail">{selectionProblem}</p>
          )}
          {tagsProblem && (
            <p id="tests-bulk-tags-problem" data-testid="tests-bulk-tags-problem" className="m-0 text-signal-fail">{tagsProblem}</p>
          )}
          {hiddenCount > 0 && (
            <p data-testid="tests-bulk-hidden" className="m-0 text-fg-2">{hiddenNotice(hiddenCount, count)}</p>
          )}
        </div>
      </div>
    </div>
  );
}
