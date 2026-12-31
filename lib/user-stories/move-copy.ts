import type { UserStoryMove } from './move-client';
import { counted } from '@lib/modules/restore-copy';

function atcs(count: number): string {
  return `${count} ${count === 1 ? 'ATC' : 'ATCs'}`;
}

export function moveCountSentence({ atcs_moved: moved, atcs_archived: archived }: UserStoryMove): string {
  const base = `${atcs(moved)} will change module`;
  return archived === 0 ? `${base}.` : `${base}, ${archived} of them archived.`;
}

export function userStoryMovedToast(title: string, destination: string, move: UserStoryMove): string {
  return move.changed
    ? `Moved "${title}" to ${destination}. ${atcs(move.atcs_moved)} changed module.`
    : `"${title}" was already in ${destination}.`;
}

export function formatUserStoryMoved(action: string, payload: Record<string, unknown>): string | null {
  if (action !== 'user_story.moved') { return null; }
  const name = (key: string) => (typeof payload[key] === 'string' && payload[key] !== '' ? payload[key] : 'another module');
  const moved = counted(typeof payload.atcs_moved === 'number' ? payload.atcs_moved : 0, 'ATC', 'ATCs');
  const route = `From ${name('old_module')} to ${name('new_module')}`;
  return moved === null ? route : `${route}, with ${moved}`;
}
