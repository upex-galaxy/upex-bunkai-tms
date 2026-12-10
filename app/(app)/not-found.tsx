'use client';

import { NotAvailableNotice } from '@components/layout/NotAvailableNotice';
import { usePathname } from 'next/navigation';

export default function AppNotFound() {
  const pathname = usePathname();
  const inProjects = pathname === '/projects' || pathname.startsWith('/projects/');

  return (
    <NotAvailableNotice
      href={inProjects ? '/projects' : '/home'}
      linkLabel={inProjects ? 'Back to projects' : 'Go to Home'}
      testId="app-not-found"
    />
  );
}
