import { BugsListSkeleton } from '@components/bugs/BugsListView';

// BK-3189 — same route-level boundary for the project's Bug Reports list.
export default function Loading() {
  return <BugsListSkeleton />;
}
