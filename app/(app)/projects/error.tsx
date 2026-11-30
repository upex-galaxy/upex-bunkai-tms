'use client';

import { Button } from '@components/ui/button';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTransition } from 'react';

// Lives above [projectSlug] because a segment's own error.tsx cannot catch that segment's layout.
export default function ProjectError({ reset }: { error: Error & { digest?: string }, reset: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const [retrying, startRetry] = useTransition();
  const segment = pathname.split('/')[2] ?? '';
  const inProject = segment !== '' && segment !== 'new';

  const retry = () => {
    startRetry(() => {
      router.refresh();
      reset();
    });
  };

  return (
    <div
      data-testid="project-load-error"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
    >
      <AlertTriangle size={28} className="text-fg-4" />
      <div role="alert" className="flex flex-col items-center gap-1">
        <div className="text-sm font-medium text-fg-1">{inProject ? 'This project could not load' : 'Projects could not load'}</div>
        <p className="max-w-sm text-sm text-fg-2">
          {inProject ? 'Retry, or open another project.' : 'Retry in a moment.'}
          {' '}
          The rest of the workspace still works.
        </p>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <Button type="button" size="sm" data-testid="project-load-retry" disabled={retrying} onClick={retry}>
          <RefreshCw size={13} />
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
        {inProject && (
          <Link
            href="/projects"
            data-testid="project-load-back"
            className="inline-flex items-center rounded-2 border border-stroke-2 bg-surface-2 px-3 py-1.5 text-xs text-fg-1 hover:border-stroke-3 hover:bg-surface-3 hover:text-fg-0"
          >
            Back to projects
          </Link>
        )}
      </div>
    </div>
  );
}
