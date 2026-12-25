import { describe, expect, it, mock } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const router = { push: () => {}, refresh: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const { MembersClient } = await import('./members-client');

describe('members invite list', () => {
  it('writes the expiry date in a fixed locale and UTC, so server and browser markup match', () => {
    const html = renderToStaticMarkup(createElement(MembersClient, {
      workspaceId: 'w1',
      workspaceName: 'Workspace',
      currentUserId: 'u1',
      callerRole: 'owner',
      members: [],
      invites: [{
        id: 'i1',
        email: 'teammate@example.com',
        role: 'member',
        expires_at: '2026-12-31T01:00:00Z',
        created_at: '2026-12-24T01:00:00Z',
        accepted_at: null,
        revoked_at: null,
        status: 'pending',
      }],
    }));
    expect(html).toContain('member · pending · expires Dec 31, 2026');
  });
});
