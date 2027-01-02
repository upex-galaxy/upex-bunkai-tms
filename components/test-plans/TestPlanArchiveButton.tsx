'use client';

import type { ButtonProps } from '@components/ui/button';
import { Button } from '@components/ui/button';
import { runPlanArchiveAction } from '@lib/test-plans/archive-action';
import { setTestPlanArchived } from '@lib/test-plans/archive-client';
import { Archive, ArchiveRestore } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

interface TestPlanArchiveButtonProps {
  testPlanId: string
  name: string
  archived: boolean
  showArchivedHref: string
  testId: string
  variant?: ButtonProps['variant']
}

export function TestPlanArchiveButton({ testPlanId, name, archived, showArchivedHref, testId, variant = 'ghost' }: TestPlanArchiveButtonProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  const run = async () => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setPending(true);
    try {
      await runPlanArchiveAction(
        { testPlanId, name, archived, showArchivedHref },
        {
          request: setTestPlanArchived,
          success: (message, options) => { toast.success(message, options); },
          error: (message, options) => { toast.error(message, options); },
          push: (href) => { router.push(href); },
          refresh: () => { router.refresh(); },
        },
        () => { void run(); },
      );
    }
    finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const Icon = archived ? ArchiveRestore : Archive;
  const idleLabel = archived ? 'Restore' : 'Archive';
  const pendingLabel = archived ? 'Restoring…' : 'Archiving…';

  return (
    <Button
      type="button"
      data-testid={testId}
      variant={variant}
      size="sm"
      disabled={pending}
      aria-busy={pending}
      aria-label={`${pending ? pendingLabel : idleLabel} ${name}`}
      onClick={() => { void run(); }}
    >
      <Icon size={13} aria-hidden="true" />
      {pending ? pendingLabel : idleLabel}
    </Button>
  );
}
