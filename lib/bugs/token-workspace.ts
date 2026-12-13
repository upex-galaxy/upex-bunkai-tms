import type { Principal } from '@lib/api/principal';
import { assertResourceTokenWorkspace } from '@lib/api/token-workspace';

export async function assertBugTokenWorkspace(
  principal: Pick<Principal, 'via' | 'workspaceId' | 'db'>,
  bugId: string,
): Promise<void> {
  await assertResourceTokenWorkspace(principal, 'bug', bugId);
}
