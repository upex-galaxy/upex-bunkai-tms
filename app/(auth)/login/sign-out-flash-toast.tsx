'use client';

import { browserFlashStorage, clearSignOutFlash, formatSignOutFlash, peekSignOutFlash } from '@lib/account/sign-out';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

export function SignOutFlashToast() {
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) {
      return;
    }
    fired.current = true;
    const flash = peekSignOutFlash(browserFlashStorage());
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
      clearSignOutFlash(browserFlashStorage());
    }, 0);
  }, []);

  return null;
}
