import type { Principal } from '@lib/api/principal';
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));
void mock.module('@lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    CRON_SECRET: 'cron',
    RESEND_DIGEST_FROM_EMAIL: 'Bunkai <onboarding@resend.dev>',
  },
}));

const USER = '00000000-0000-4000-8000-000000000001';
const WORKSPACE = '00000000-0000-4000-8000-000000000002';
const TEST = '00000000-0000-4000-8000-000000000003';
const ENVIRONMENT = '00000000-0000-4000-8000-000000000004';

type Row = Record<string, unknown>;
let keys: Row[] = [];
let runs: { id: string, startToken: string }[] = [];
let loseNextAnswer = false;

function idempotencyKeys() {
  const filters: ((row: Row) => boolean)[] = [];
  let patch: Row | null = null;
  const matching = () => keys.filter(row => filters.every(accepts => accepts(row)));
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => {
      filters.push(row => row[column] === value);
      return query;
    },
    update: (values: Row) => {
      patch = values;
      return query;
    },
    insert: (values: Row) => {
      const row = { ...values, id: crypto.randomUUID(), expires_at: new Date(Date.now() + 86_400_000).toISOString() };
      keys.push(row);
      return { select: () => ({ single: async () => ({ data: { id: row.id }, error: null }) }) };
    },
    maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => {
      const rows = matching();
      for (const row of rows) { Object.assign(row, patch); }
      return resolve({ data: rows.map(row => ({ id: row.id })), error: null });
    },
  };
  return query;
}

const admin = {
  from: () => idempotencyKeys(),
  rpc: async (_name: string, args: { p_start_token: string }) => {
    const existing = runs.find(run => run.startToken === args.p_start_token);
    const run = existing ?? { id: crypto.randomUUID(), startToken: args.p_start_token };
    if (!existing) { runs.push(run); }
    if (loseNextAnswer) {
      loseNextAnswer = false;
      return { data: null, error: { message: 'fetch failed' } };
    }
    return { data: { id: run.id, replayed: existing !== undefined }, error: null };
  },
};
void mock.module('@lib/supabase/admin', () => ({ createAdminClient: () => admin }));

const principal: Principal = {
  userId: USER,
  workspaceId: WORKSPACE,
  capabilities: ['run:execute'],
  via: 'bearer',
  tokenId: null,
  db: {
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { workspace_id: WORKSPACE }, error: null }) };
      return query;
    },
  } as unknown as Principal['db'],
};
const realPrincipal = await import('@lib/api/principal');
void mock.module('@lib/api/principal', () => ({ ...realPrincipal, resolveIdentity: async () => principal }));

const { POST } = await import('./route');

async function start(key: string, body: Row = {}) {
  const response = await POST(new NextRequest('https://app.test/api/v1/runs', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify({ test_id: TEST, environment_id: ENVIRONMENT, executor_mode: 'agent', ...body }),
  }));
  const json = await response.json() as { run?: { id: string }, error?: { code: string, message: string } };
  return { status: response.status, runId: json.run?.id, message: json.error?.message };
}

beforeEach(() => {
  keys = [];
  runs = [];
  loseNextAnswer = false;
});

describe('BK-3621: retrying POST /runs with the same Idempotency-Key', () => {
  for (const [name, body] of [
    ['agent, no start_token', {}],
    ['no executor_mode, no start_token', { executor_mode: undefined }],
    ['agent, with start_token', { start_token: 'nightly-42' }],
  ] as [string, Row][]) {
    it(`returns the stored 201 and the same run: ${name}`, async () => {
      const first = await start('retry-key-1', body);
      const second = await start('retry-key-1', body);
      expect(first.status).toBe(201);
      expect(second).toEqual(first);
      expect(runs).toHaveLength(1);
    });
  }

  it('returns the run already opened when the first attempt lost the database answer', async () => {
    loseNextAnswer = true;
    expect((await start('retry-key-1')).status).toBe(500);

    const retry = await start('retry-key-1');
    expect(retry).toMatchObject({ status: 200, runId: runs[0].id });
    expect(runs).toHaveLength(1);
  });

  it('opens a new run for each new key', async () => {
    const first = await start('retry-key-1');
    const second = await start('retry-key-2');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.runId).not.toBe(first.runId);
  });

  it('still refuses the same key with a different payload', async () => {
    await start('retry-key-1');
    for (const body of [{ executor_mode: 'ci' }, { start_token: 'nightly-42' }]) {
      expect(await start('retry-key-1', body)).toMatchObject({
        status: 409,
        message: 'Idempotency-Key reused with a different request payload.',
      });
    }
    expect(runs).toHaveLength(1);
  });
});
