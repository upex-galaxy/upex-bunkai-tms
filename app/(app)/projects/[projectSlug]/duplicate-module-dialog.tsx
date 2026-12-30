'use client';

import type { TakenSibling } from '@lib/modules/duplicate-name';
import { revalidateAfterAtcCreated } from '@app/(app)/atcs/actions';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { duplicateModule } from '@lib/modules/duplicate-client';
import { duplicateModuleToast } from '@lib/modules/duplicate-copy';
import { duplicateCandidate, firstFreeCopy } from '@lib/modules/duplicate-name';
import { Files } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

interface DuplicateModuleDialogProps {
  moduleId: string
  moduleName: string
  siblings: TakenSibling[]
  onDuplicated: (newModuleId: string) => void
  onPendingChange: (pending: boolean) => void
  onCancel: () => void
}

export function DuplicateModuleDialog({ moduleId, moduleName, siblings, onDuplicated, onPendingChange, onCancel }: DuplicateModuleDialogProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(() => duplicateCandidate(moduleName, firstFreeCopy(moduleName, siblings)).name);
  const [touched, setTouched] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { inputRef.current?.select(); }, []);

  const isValid = name.trim().length >= 2 && !submitting;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) { return; }
    setSubmitting(true);
    onPendingChange(true);
    setError(null);
    const result = await duplicateModule(moduleId, { newName: touched ? name.trim() : undefined, idempotencyKey });
    if (!result.ok) {
      setError(result.errorMessage);
      setSubmitting(false);
      onPendingChange(false);
      return;
    }
    await revalidateAfterAtcCreated().catch(() => {});
    toast.success(duplicateModuleToast(result.duplicated));
    router.refresh();
    onPendingChange(false);
    onDuplicated(result.duplicated.module.id);
  };

  return (
    <form
      onSubmit={(e) => { void onSubmit(e); }}
      data-testid="duplicate-module-form"
      className="w-full rounded-3 border border-stroke-2 bg-surface-1 p-5"
    >
      <div className="mb-4">
        <div className="mb-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-accent">
          Duplicate module
        </div>
        <p className="m-0 break-words text-xs text-fg-3">
          Copies the active sub-modules, user stories, acceptance criteria and ATCs of
          {' '}
          <span className="font-medium text-fg-1">{moduleName}</span>
          . Tests, runs, bugs, Jira links and archived items are not copied.
        </p>
      </div>

      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-fg-2">
          Module name
        </span>
        <Input
          ref={inputRef}
          data-testid="duplicate-module-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setTouched(true);
            setIdempotencyKey(crypto.randomUUID());
            if (error) { setError(null); }
          }}
          className="h-9 text-sm"
        />
      </label>

      {error !== null && (
        <p role="alert" data-testid="duplicate-module-error" className="m-0 mb-3 break-words text-xs text-signal-fail">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="submit"
          data-testid="duplicate-module-submit"
          variant="primary"
          size="sm"
          disabled={!isValid}
        >
          <Files size={13} aria-hidden />
          {submitting ? 'Duplicating…' : 'Duplicate module'}
        </Button>
        <Button
          type="button"
          data-testid="duplicate-module-cancel"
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
