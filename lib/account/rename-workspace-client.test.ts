import { describe, expect, it } from 'bun:test';
import { renameWorkspace } from './rename-workspace-client';

const ID = '00000000-0000-4000-8000-000000000001';

function respond(status: number, body: unknown = {}) {
  return async () => new Response(JSON.stringify(body), { status });
}

describe('renameWorkspace (BK-1993)', () => {
  it('sends a PATCH with the name and returns the stored name', async () => {
    let seen: { url: string, init: RequestInit } | null = null;
    const outcome = await renameWorkspace({ workspaceId: ID, name: 'Acme Quality' }, async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ workspace: { name: 'Acme Quality' } }), { status: 200 });
    });
    expect(outcome).toEqual({ kind: 'renamed', name: 'Acme Quality' });
    expect(seen!.url).toBe(`/api/v1/workspaces/${ID}`);
    expect(seen!.init.method).toBe('PATCH');
    expect(seen!.init.body).toBe(JSON.stringify({ name: 'Acme Quality' }));
  });

  it('maps 403 to the "no longer allowed" copy', async () => {
    expect(await renameWorkspace({ workspaceId: ID, name: 'X' }, respond(403))).toEqual({ kind: 'forbidden', message: 'You can no longer rename this workspace.' });
  });

  it('maps 422 to a field-level message', async () => {
    expect(await renameWorkspace({ workspaceId: ID, name: 'a\nb' }, respond(422))).toEqual({ kind: 'invalid', message: 'Workspace name cannot contain line breaks, tabs or hidden formatting characters' });
  });

  it('shows the validation message the server sent for a 422', async () => {
    const body = { error: { code: 'validation_failed', details: [{ message: 'Workspace name must be 80 characters or fewer' }] } };
    expect(await renameWorkspace({ workspaceId: ID, name: 'X' }, respond(422, body))).toEqual({ kind: 'invalid', message: 'Workspace name must be 80 characters or fewer' });
  });

  it('never shows the connection message for a 422 without details', async () => {
    const outcome = await renameWorkspace({ workspaceId: ID, name: 'Acme' }, respond(422));
    expect(outcome).toEqual({ kind: 'invalid', message: 'Workspace name cannot contain line breaks, tabs or hidden formatting characters' });
  });

  it.each([500, 429, 503])('maps %d to the retry copy', async (status) => {
    expect(await renameWorkspace({ workspaceId: ID, name: 'X' }, respond(status))).toEqual({ kind: 'error', message: 'Could not save. Check your connection and try again.' });
  });

  it('maps a network failure to the retry copy', async () => {
    const outcome = await renameWorkspace({ workspaceId: ID, name: 'X' }, async () => { throw new TypeError('offline'); });
    expect(outcome).toEqual({ kind: 'error', message: 'Could not save. Check your connection and try again.' });
  });
});
