import { WorkspaceBugsPageHeader, WorkspaceBugsSkeleton } from '@components/bugs/WorkspaceBugsView';

// BK-3189 — a route-level loading boundary: on a client navigation (including a
// workspace switch) the router paints this at once instead of staying on the
// previous page while the server response is pending.
export default function Loading() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspaceBugsPageHeader />
      <WorkspaceBugsSkeleton />
    </div>
  );
}
