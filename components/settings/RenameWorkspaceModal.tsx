'use client';

import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Label } from '@components/ui/label';
import { renameWorkspace } from '@lib/account/rename-workspace-client';
import { backdropDismissProps, useGuardedDismiss, useModalDismiss } from '@lib/hooks/use-modal-dismiss';
import { createSubmitGuard } from '@lib/saved-views/menu-state';
import { countCodePoints, parseWorkspaceName, WORKSPACE_NAME_COPY, WORKSPACE_NAME_MAX, workspaceNameMessage } from '@lib/workspaces/name';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface RenameWorkspaceTarget {
  id: string
  slug: string
  name: string
}

interface RenameWorkspaceModalProps {
  workspace: RenameWorkspaceTarget | null
  onClose: () => void
}

export function RenameWorkspaceModal({ workspace, onClose }: RenameWorkspaceModalProps) {
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const guard = useMemo(() => createSubmitGuard(), []);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const open = workspace !== null;

  const requestClose = () => {
    if (!submitting) {
      onClose();
    }
  };

  useModalDismiss(open, requestClose, containerRef);
  const dismiss = useGuardedDismiss(open, requestClose);

  useEffect(() => {
    if (workspace) {
      setValue(workspace.name);
      setError(null);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [workspace]);

  if (!workspace) {
    return null;
  }

  const parsed = parseWorkspaceName(value);
  const length = countCodePoints(parsed.ok ? parsed.value : value.trim());

  const handleSubmit = async () => {
    if (!parsed.ok) {
      setError(workspaceNameMessage(parsed.issue));
      return;
    }
    if (!guard.tryEnter()) {
      return;
    }
    setSubmitting(true);
    try {
      const outcome = await renameWorkspace({ workspaceId: workspace.id, name: parsed.value });
      if (outcome.kind === 'renamed') {
        toast.success(WORKSPACE_NAME_COPY.renamed);
        onClose();
        router.refresh();
        return;
      }
      setError(outcome.message);
    }
    finally {
      guard.leave();
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      {...backdropDismissProps(dismiss)}
    >
      <div
        ref={containerRef}
        data-testid="rename-workspace-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-workspace-title"
        className="w-full max-w-[460px] rounded-3 border border-stroke-2 bg-surface-1 p-5"
        onClick={e => e.stopPropagation()}
      >
        <div id="rename-workspace-title" className="mb-3 text-sm font-semibold text-fg-0">
          Rename workspace
        </div>
        <p className="m-0 text-sm text-fg-1">
          Only the name changes. The address
          {' '}
          <span className="font-mono text-fg-0">{workspace.slug}</span>
          {' '}
          stays the same.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <div className="mt-4 flex flex-col gap-1">
            <Label htmlFor="rename-workspace-input">Workspace name</Label>
            <Input
              ref={inputRef}
              id="rename-workspace-input"
              data-testid="rename-workspace-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              aria-invalid={error !== null}
              aria-describedby="rename-workspace-error rename-workspace-counter"
              disabled={submitting}
            />
            <div className="flex items-start justify-between gap-2 text-2xs">
              <span id="rename-workspace-error" role="alert" data-testid="rename-workspace-error" className="min-h-4 text-signal-fail">{error}</span>
              <span
                id="rename-workspace-counter"
                data-testid="rename-workspace-counter"
                className={length > WORKSPACE_NAME_MAX ? 'text-signal-fail' : 'text-fg-4'}
              >
                {length}
                /
                {WORKSPACE_NAME_MAX}
              </span>
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="rename-workspace-submit"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="rename-workspace-cancel"
              onClick={requestClose}
              disabled={submitting}
            >
              Cancel
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
