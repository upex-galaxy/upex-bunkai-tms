'use client';

import type { ArchivedTestRow } from '@lib/tests/project-tests';
import { ArchivedTestsView } from '@components/tests/ArchivedTestsView';
import { useWorkbench } from '../../workbench-context';

export function ArchivedTestsList({ rows, error }: { rows: ArchivedTestRow[], error: string | null }) {
  const { projectSlug, canCreate } = useWorkbench();
  return <ArchivedTestsView projectSlug={projectSlug} rows={rows} error={error} canRestore={canCreate} />;
}
