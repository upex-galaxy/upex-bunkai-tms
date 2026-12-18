import type { ActivityKind } from '@lib/activity/kinds';

export const EVERYONE_ACTIVITY_LABEL = 'Everyone';

export interface ActivityMember {
  user_id: string
  email: string
}

const MEMBER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sortActivityMembers(members: readonly ActivityMember[]): ActivityMember[] {
  return [...members].sort((a, b) => {
    const left = a.email.toLowerCase();
    const right = b.email.toLowerCase();
    if (left !== right) {
      return left < right ? -1 : 1;
    }
    return a.user_id < b.user_id ? -1 : 1;
  });
}

export function resolveActivityPerson(
  raw: string | readonly string[] | null | undefined,
  members: readonly ActivityMember[],
): string | null {
  if (typeof raw !== 'string' || !MEMBER_ID_PATTERN.test(raw)) {
    return null;
  }
  const id = raw.toLowerCase();
  return members.some(member => member.user_id.toLowerCase() === id) ? id : null;
}

export function buildActivityHref(params: { kind: ActivityKind | null, person: string | null }): string {
  const query = new URLSearchParams();
  if (params.kind !== null) {
    query.set('kind', params.kind);
  }
  if (params.person !== null) {
    query.set('person', params.person);
  }
  const text = query.toString();
  return text === '' ? '/activity' : `/activity?${text}`;
}
