import { FileQuestion } from 'lucide-react';
import Link from 'next/link';

interface NotAvailableNoticeProps {
  href: string
  linkLabel: string
  testId: string
  fullPage?: boolean
}

export function NotAvailableNotice({ href, linkLabel, testId, fullPage = false }: NotAvailableNoticeProps) {
  const Heading = fullPage ? 'h1' : 'div';

  return (
    <main
      data-testid={testId}
      className={`flex flex-col items-center justify-center gap-3 px-6 text-center ${fullPage ? 'min-h-screen' : 'min-h-0 flex-1'}`}
    >
      <FileQuestion size={28} className="text-fg-4" aria-hidden="true" />
      <Heading className="text-sm font-medium text-fg-1">This page is not available</Heading>
      <p className="max-w-sm text-xs leading-relaxed text-fg-3">
        It may have been moved or deleted, or you don’t have access to it.
      </p>
      <Link
        href={href}
        className="mt-1 inline-flex items-center rounded-2 border border-stroke-2 bg-surface-2 px-3 py-1.5 text-xs text-fg-1 hover:border-stroke-3 hover:bg-surface-3 hover:text-fg-0"
      >
        {linkLabel}
      </Link>
    </main>
  );
}
