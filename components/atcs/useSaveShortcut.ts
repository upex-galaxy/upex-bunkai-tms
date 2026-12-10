'use client';

import { isSaveShortcut } from '@lib/atcs/save-shortcut';
import { isMacPlatform, isModalOverlayOpen } from '@lib/runs/runner-keyboard';
import { useEffect, useRef, useSyncExternalStore } from 'react';

const subscribeToNothing = () => () => {};
const readIsMac = () => isMacPlatform(navigator);
const readIsMacOnServer = () => false;

export function useSaveShortcut(onSave: () => void): { isMac: boolean } {
  const isMac = useSyncExternalStore(subscribeToNothing, readIsMac, readIsMacOnServer);
  const onSaveRef = useRef(onSave);
  const isMacRef = useRef(isMac);

  useEffect(() => {
    onSaveRef.current = onSave;
    isMacRef.current = isMac;
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (!isSaveShortcut(event, isMacRef.current)) { return; }
      event.preventDefault();
      if (event.repeat || isModalOverlayOpen(document)) { return; }
      onSaveRef.current();
    };
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  return { isMac };
}
