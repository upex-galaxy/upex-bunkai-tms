import { NotAvailableNotice } from '@components/layout/NotAvailableNotice';

export default function RootNotFound() {
  return <NotAvailableNotice fullPage href="/" linkLabel="Go to Bunkai" testId="not-found-page" />;
}
