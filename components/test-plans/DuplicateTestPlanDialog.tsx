'use client';

import type { DuplicatedTestPlan } from '@lib/test-plans/duplicate';
import { TestPlanForm } from '@components/test-plans/TestPlanForm';
import { backdropDismissProps, useGuardedDismiss, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { suggestedCopyName } from '@lib/test-plans/duplicate';
import { useRef, useState } from 'react';

interface DuplicateTestPlanDialogProps {
  open: boolean
  onClose: () => void
  source: { id: string, name: string, description: string, goal: string }
  onDuplicated: (result: DuplicatedTestPlan) => void
}

export function DuplicateTestPlanDialog({ open, onClose, source, onDuplicated }: DuplicateTestPlanDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);

  const dismiss = () => {
    if (!pending) { onClose(); }
  };
  useModalDismiss(open, dismiss, panelRef);
  const backdropDismiss = useGuardedDismiss(open, dismiss);

  if (!open) { return null; }

  return (
    <div
      data-testid="duplicate-test-plan-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      {...backdropDismissProps(backdropDismiss)}
    >
      <div
        ref={panelRef}
        data-testid="duplicate-test-plan-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Duplicate test plan"
        className="max-h-[85vh] w-full max-w-[520px] overflow-y-auto rounded-3"
        onClick={e => e.stopPropagation()}
      >
        <TestPlanForm
          mode="duplicate"
          targetId={source.id}
          sourceName={source.name}
          initialName={suggestedCopyName(source.name)}
          initialDescription={source.description}
          initialGoal={source.goal}
          onPendingChange={setPending}
          onDuplicated={onDuplicated}
          onCancel={dismiss}
        />
      </div>
    </div>
  );
}
