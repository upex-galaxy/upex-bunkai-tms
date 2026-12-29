import type { NextRequest } from 'next/server';

// BK-039's opt-in: `?include_archived=true`, and nothing else, asks a read for
// archived rows. Applies to the Module, User Story and Acceptance Criterion listings
// (AI Tech Lead ruling on BK-601), to the defect listings (BK-3309), to the read of
// one User Story (BK-3317) and to a Project's Tests (BK-3308). Extending it to another family is new scope.
export function wantsArchivedRows(request: NextRequest): boolean {
  return new URL(request.url).searchParams.get('include_archived') === 'true';
}
