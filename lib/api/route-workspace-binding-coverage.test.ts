import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanRoutePostures } from '@lib/api/route-posture-scan';
import { describe, expect, it } from 'bun:test';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const API_ROOT = join(REPO_ROOT, 'app', 'api');
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const DIRECT_BINDING_CALLS = [
  'assertTokenWorkspaceMatch',
  'assertResourceTokenWorkspace',
  'assertWorkspaceContext',
  'assertBugTokenWorkspace',
  'pickBulkEditWorkspace',
] as const;

const DELEGATED_BINDING_HELPERS: Record<string, { file: string, guardPattern: RegExp }> = {
  performBugBulkEdit: {
    file: 'app/api/v1/bugs/bulk-edit/route.ts',
    guardPattern: /\bassertTokenWorkspaceMatch\s*\(/,
  },
  handleBugArchiveAction: {
    file: 'app/api/v1/bugs/archive-state.ts',
    guardPattern: /\bassertBugTokenWorkspace\s*\(/,
  },
  assertCanAdministerRepository: {
    file: 'lib/repository-settings/repository-settings.ts',
    guardPattern: /\bassertWorkspaceContext\s*\(/,
  },
  assertCanAdministerTracker: {
    file: 'lib/tracker-settings/access.ts',
    guardPattern: /\bassertWorkspaceContext\s*\(/,
  },
  assertCanAdministerJiraConnection: {
    file: 'lib/jira/connection-access.ts',
    guardPattern: /\bassertWorkspaceContext\s*\(/,
  },
  executeRunSubmission: {
    file: 'lib/runs/submit-automated-run.ts',
    guardPattern: /\bprincipal\.workspaceId\b/,
  },
  executeUpload: {
    file: 'lib/runs/ci-upload-service.ts',
    guardPattern: /\bcaller\.workspaceId\b/,
  },
  previewUpload: {
    file: 'lib/runs/ci-upload-service.ts',
    guardPattern: /\bcaller\.workspaceId\b/,
  },
};

interface AllowlistEntry {
  category: 'public' | 'cookie-only' | 'authenticated'
  why: string
}

const NON_WORKSPACE_WRITE_ALLOWLIST: Record<string, AllowlistEntry> = {
  'app/api/v1/admin/send-digest/route.ts::POST': {
    category: 'public',
    why: 'Scheduled cron endpoint authenticated by CRON_SECRET, never by a personal access token.',
  },
  'app/api/v1/admin/storage-cleanup/route.ts::POST': {
    category: 'public',
    why: 'Scheduled cron endpoint authenticated by CRON_SECRET, never by a personal access token.',
  },
  'app/api/v1/auth/check-email/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication email lookup before any user or workspace principal exists.',
  },
  'app/api/v1/auth/confirm/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication email confirmation before any user or workspace principal exists.',
  },
  'app/api/v1/auth/magic-link/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication magic-link request before any user or workspace principal exists.',
  },
  'app/api/v1/auth/resend/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication verification resend before any user or workspace principal exists.',
  },
  'app/api/v1/auth/signin/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication sign-in endpoint before any user or workspace principal exists.',
  },
  'app/api/v1/auth/signup/route.ts::POST': {
    category: 'public',
    why: 'Pre-authentication sign-up endpoint before any user or workspace principal exists.',
  },
  'app/api/v1/billing/webhook/route.ts::POST': {
    category: 'public',
    why: 'Stripe webhook verified by webhook signature, never by a personal access token.',
  },
  'app/api/v1/auth/sign-out/route.ts::POST': {
    category: 'cookie-only',
    why: 'Browser session sign-out rejects every bearer token at the gateway.',
  },
  'app/api/v1/me/active-workspace/route.ts::POST': {
    category: 'cookie-only',
    why: 'Active-workspace cookie switch rejects every bearer token at the gateway.',
  },
  'app/api/v1/me/display-name/route.ts::DELETE': {
    category: 'cookie-only',
    why: 'Personal identity display-name reset rejects every bearer token at the gateway.',
  },
  'app/api/v1/me/display-name/route.ts::PUT': {
    category: 'cookie-only',
    why: 'Personal identity display-name update rejects every bearer token at the gateway.',
  },
  'app/api/v1/tokens/[id]/route.ts::DELETE': {
    category: 'cookie-only',
    why: 'Token revocation rejects every bearer token at the gateway.',
  },
  'app/api/v1/tokens/route.ts::POST': {
    category: 'cookie-only',
    why: 'Token issuance rejects every bearer token at the gateway.',
  },
  'app/api/v1/workspaces/[id]/data-export/route.ts::POST': {
    category: 'cookie-only',
    why: 'Workspace data export rejects every bearer token at the gateway.',
  },
  'app/api/v1/workspaces/[id]/membership/route.ts::DELETE': {
    category: 'cookie-only',
    why: 'Leaving a workspace rejects every bearer token at the gateway.',
  },
  'app/api/v1/workspaces/[id]/restore/route.ts::POST': {
    category: 'cookie-only',
    why: 'Workspace restore rejects every bearer token at the gateway.',
  },
  'app/api/v1/workspaces/[id]/route.ts::DELETE': {
    category: 'cookie-only',
    why: 'Workspace deletion rejects every bearer token at the gateway.',
  },
  'app/api/v1/invites/accept/route.ts::POST': {
    category: 'authenticated',
    why: 'Accepts a pending invite by token for the authenticated user before membership exists.',
  },
  'app/api/v1/notification-preferences/route.ts::PATCH': {
    category: 'authenticated',
    why: 'User-scoped notification preferences across the account, not bound to a single workspace.',
  },
  'app/api/v1/notifications/[id]/read/route.ts::POST': {
    category: 'authenticated',
    why: 'Marks a single personal notification row owned by the caller read across their inbox.',
  },
  'app/api/v1/workspaces/route.ts::POST': {
    category: 'authenticated',
    why: 'Bootstraps a brand-new workspace that does not yet have an id to scope against.',
  },
};

function endOfStringLiteral(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') {
      i++;
      continue;
    }
    if (source[i] === quote) {
      return i;
    }
  }
  return -1;
}

function matchingParen(source: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) { return -1; }
      i = nl;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) { return -1; }
      i = end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = endOfStringLiteral(source, i);
      if (i === -1) { return -1; }
      continue;
    }
    if (ch === '(') {
      depth++;
    }
    else if (ch === ')') {
      depth--;
      if (depth === 0) { return i; }
    }
  }
  return -1;
}

function stripComments(segment: string): string {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '/' && segment[i + 1] === '/') {
      const nl = segment.indexOf('\n', i);
      if (nl === -1) { break; }
      i = nl - 1;
      continue;
    }
    if (ch === '/' && segment[i + 1] === '*') {
      const end = segment.indexOf('*/', i + 2);
      if (end === -1) { break; }
      i = end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const end = endOfStringLiteral(segment, i);
      if (end === -1) { break; }
      out += segment.slice(i, end + 1);
      i = end;
      continue;
    }
    out += ch;
  }
  return out;
}

function extractHandlerBody(source: string, method: string): string {
  const re = new RegExp(`^export\\s+const\\s+${method}\\s*=\\s*withApiHandler\\(`, 'm');
  const match = re.exec(source);
  if (!match) {
    return '';
  }
  const openParen = match.index + match[0].length - 1;
  const closeParen = matchingParen(source, openParen);
  if (closeParen === -1) {
    return '';
  }
  return stripComments(source.slice(openParen + 1, closeParen));
}

function hasWorkspaceBinding(handlerBody: string): boolean {
  for (const fn of DIRECT_BINDING_CALLS) {
    if (new RegExp(`\\b${fn}\\s*\\(`).test(handlerBody)) {
      return true;
    }
  }
  for (const fn of Object.keys(DELEGATED_BINDING_HELPERS)) {
    if (new RegExp(`\\b${fn}\\s*\\(`).test(handlerBody)) {
      return true;
    }
  }
  return false;
}

describe('workspace-scoped token binding coverage across mutating API routes', () => {
  const mutatingHandlers = scanRoutePostures(API_ROOT, REPO_ROOT).filter(row =>
    MUTATING_METHODS.has(row.method),
  );

  const bound: string[] = [];
  const allowlisted: string[] = [];
  const unbound: string[] = [];
  const doubleListed: string[] = [];

  for (const row of mutatingHandlers) {
    const id = `${row.file}::${row.method}`;
    const source = readFileSync(join(REPO_ROOT, row.file), 'utf8');
    const body = extractHandlerBody(source, row.method);
    const isBound = hasWorkspaceBinding(body);
    const isAllowlisted = id in NON_WORKSPACE_WRITE_ALLOWLIST;

    if (isBound && isAllowlisted) {
      doubleListed.push(id);
    }
    else if (isBound) {
      bound.push(id);
    }
    else if (isAllowlisted) {
      allowlisted.push(id);
    }
    else {
      unbound.push(id);
    }
  }

  it('binds or explicitly allowlists every mutating handler under app/api', () => {
    expect(unbound).toEqual([]);
  });

  it('keeps bound handlers out of the non-workspace allowlist', () => {
    expect(doubleListed).toEqual([]);
  });

  it('carries no stale entries in NON_WORKSPACE_WRITE_ALLOWLIST', () => {
    const existing = new Set(mutatingHandlers.map(r => `${r.file}::${r.method}`));
    const stale = Object.keys(NON_WORKSPACE_WRITE_ALLOWLIST).filter(id => !existing.has(id));
    expect(stale).toEqual([]);
  });

  it('requires a non-empty why and matching auth posture for every allowlist entry', () => {
    const byId = new Map(mutatingHandlers.map(r => [`${r.file}::${r.method}`, r]));
    for (const [id, entry] of Object.entries(NON_WORKSPACE_WRITE_ALLOWLIST)) {
      expect(entry.why.trim().length).toBeGreaterThan(0);
      const row = byId.get(id);
      expect(`${id} -> ${row?.posture ?? '<missing>'}`).toBe(`${id} -> ${entry.category}`);
    }
  });

  it('verifies every delegated binding helper still enforces its underlying workspace guard', () => {
    for (const [name, helper] of Object.entries(DELEGATED_BINDING_HELPERS)) {
      const source = stripComments(readFileSync(join(REPO_ROOT, helper.file), 'utf8'));
      expect(`${name} in ${helper.file}: ${helper.guardPattern.test(source)}`)
        .toBe(`${name} in ${helper.file}: true`);
    }
  });

  it('binds the reads that can return archived rows of another workspace', () => {
    for (const file of ['app/api/v1/projects/[id]/tests/route.ts', 'app/api/v1/user-stories/[id]/route.ts']) {
      const body = extractHandlerBody(readFileSync(join(REPO_ROOT, file), 'utf8'), 'GET');
      expect(`${file}::GET bound: ${hasWorkspaceBinding(body)}`).toBe(`${file}::GET bound: true`);
    }
  });

  it('accounts for all 115 mutating handlers (92 bound, 23 allowlisted)', () => {
    expect(bound.length).toBe(92);
    expect(allowlisted.length).toBe(23);
    expect(bound.length + allowlisted.length).toBe(mutatingHandlers.length);
  });
});
