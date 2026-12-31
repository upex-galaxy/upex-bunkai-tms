import { counted } from '@lib/modules/restore-copy';

export function formatUserStoryMoved(action: string, payload: Record<string, unknown>): string | null {
  if (action !== 'user_story.moved') { return null; }
  const name = (key: string) => (typeof payload[key] === 'string' && payload[key] !== '' ? payload[key] : 'another module');
  const atcs = counted(typeof payload.atcs_moved === 'number' ? payload.atcs_moved : 0, 'ATC', 'ATCs');
  const route = `From ${name('old_module')} to ${name('new_module')}`;
  return atcs === null ? route : `${route}, with ${atcs}`;
}
