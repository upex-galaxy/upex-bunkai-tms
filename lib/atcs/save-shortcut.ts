export interface SaveShortcutKeyEvent {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

function isSKey(event: SaveShortcutKeyEvent): boolean {
  if (event.key.toLowerCase() === 's') { return true; }
  return event.code === 'KeyS' && !/^[a-z]$/i.test(event.key);
}

export function isSaveShortcut(event: SaveShortcutKeyEvent, isMac: boolean): boolean {
  if (event.isComposing === true || event.keyCode === 229) { return false; }
  if (!isSKey(event)) { return false; }
  if (event.altKey || event.shiftKey) { return false; }
  return isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function saveShortcutKeys(isMac: boolean): [string, string] {
  return [isMac ? '⌘' : 'Ctrl', 'S'];
}

export function saveShortcutHint(isMac: boolean): string {
  return saveShortcutKeys(isMac).join(isMac ? '' : '+');
}
