import { WorkspaceBugsPageHeader, WorkspaceBugsSkeleton } from '@components/bugs/WorkspaceBugsView';

export default function Loading() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspaceBugsPageHeader />
      <WorkspaceBugsSkeleton />
    </div>
  );
}
