import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logRequest } from './logging';

const FAKE_PAT = 'bk_pat_AbCdEfGhIjKl.fakeRemainder000';

type ConsoleMethod = 'log' | 'warn' | 'error';

const spies = new Map<ConsoleMethod, ReturnType<typeof spyOn>>();

beforeEach(() => {
  for (const method of ['log', 'warn', 'error'] as const) {
    spies.set(method, spyOn(console, method).mockImplementation(() => undefined));
  }
});

afterEach(() => {
  for (const spy of spies.values()) {
    spy.mockRestore();
  }
});

function written(method: ConsoleMethod): string {
  const calls = spies.get(method)?.mock.calls ?? [];
  expect(calls).toHaveLength(1);
  return String(calls[0]?.[0]);
}

describe('logRequest redaction', () => {
  it.each([
    ['info', 'log'],
    ['warn', 'warn'],
    ['error', 'error'],
  ] as const)('redacts a secret in the message at level %s', (level, method) => {
    logRequest(level, {
      request_id: 'req-1',
      method: 'POST',
      path: '/api/v1/tokens',
      status: 401,
      message: `bad token ${FAKE_PAT}`,
    });
    const line = written(method);
    expect(line).toContain('bk_pat_AbCdEfGhIjKl.[REDACTED]');
    expect(line).not.toContain('fakeRemainder000');
  });

  it('redacts a secret in a URL query inside the message', () => {
    logRequest('warn', {
      request_id: 'req-2',
      method: 'GET',
      path: '/invites/accept',
      message: 'GET https://x.test/invites/accept?token=fake123&a=1',
    });
    expect(written('warn')).toContain('?token=[REDACTED]&a=1');
  });

  it('keeps the structured fields and their types', () => {
    logRequest('info', {
      request_id: 'req-3',
      method: 'GET',
      path: '/api/v1/x',
      status: 200,
      duration_ms: 12,
      user_id: 'u-1',
    });
    const parsed = JSON.parse(written('log')) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: 'info',
      component: 'api',
      request_id: 'req-3',
      method: 'GET',
      path: '/api/v1/x',
      status: 200,
      duration_ms: 12,
      user_id: 'u-1',
    });
  });
});
