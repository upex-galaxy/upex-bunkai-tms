'use client';

import { browserFlashStorage, formatSignOutFlash, readSignOutFlash } from '@lib/account/sign-out';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

// Shows the outcome of "Sign out everywhere and revoke tokens" once (BK-2706,
// TL-2). The account menu writes a one-shot sessionStorage flash before the
// hard navigation to /login; reading it removes it, so a reload shows nothing,
// and a crafted link cannot forge it (nothing travels in the address).
export function SignOutFlashToast() {
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) {
      return;
    }
    fired.current = true;
    const flash = readSignOutFlash(browserFlashStorage());
    if (!flash) {
      return;
    }
    const message = formatSignOutFlash(flash);
    // The root layout's <Toaster> subscribes in its own effect, which runs after this page's; a toast raised before that is dropped.
    setTimeout(() => {
      if (flash.kind === 'everywhere') {
        toast.success(message, { duration: 10000 });
      }
      else {
        toast(message, { duration: 15000 });
      }
    }, 0);
  }, []);

  return null;
}
