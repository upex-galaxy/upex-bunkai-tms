'use client';

import type { HeaderCheckState } from '@lib/selection/row-selection';
import { useEffect, useRef } from 'react';

export function TestsSelectAllCheckbox({ state, onToggle }: { state: HeaderCheckState, onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) { ref.current.indeterminate = state === 'some'; }
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      data-testid="tests-select-all"
      aria-label="Select all Tests shown"
      checked={state === 'all'}
      onChange={onToggle}
      className="size-3.5 cursor-pointer accent-accent"
    />
  );
}
