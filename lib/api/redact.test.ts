import { describe, expect, it } from 'bun:test';
import { redactSecrets } from './redact';

const FAKE_PAT = 'bk_pat_AbCdEfGhIjKl.fakeRemainder000';
const FAKE_INVITE = 'bk_inv_fakeInviteSecret000';
const FAKE_JWT = 'eyJmYWtl.eyJmYWtl.c2lnbmF0dXJl';

function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(redactSecrets(value)));
}

describe('redactSecrets: keys', () => {
  it('redacts a refresh_token and keeps token_type', () => {
    const out = roundTrip({ session: { refresh_token: 'rt-fake-9f3k', token_type: 'bearer' } });
    expect(out).toEqual({ session: { refresh_token: '[REDACTED]', token_type: 'bearer' } });
    expect(JSON.stringify(out)).not.toContain('rt-fake-9f3k');
  });

  it('redacts pat.token and keeps token_prefix and name', () => {
    const out = roundTrip({ pat: { token: FAKE_PAT, token_prefix: 'AbCdEfGhIjKl', name: 'cli-signin' } });
    expect(out).toEqual({ pat: { token: '[REDACTED]', token_prefix: 'AbCdEfGhIjKl', name: 'cli-signin' } });
  });

  it('redacts a string-valued pat as a whole', () => {
    expect(roundTrip({ pat: FAKE_PAT })).toEqual({ pat: '[REDACTED]' });
  });

  it.each([
    'refresh_token',
    'refreshToken',
    'access_token',
    'token',
    'password',
    'secret',
    'client_secret',
    'api_token',
    'Authorization',
    'cookie',
    'set-cookie',
    'accept_url',
    'REFRESH-TOKEN',
  ])('redacts %s nested two levels inside arrays', (key) => {
    const out = roundTrip({ outer: [{ inner: [{ [key]: 'fake-value', keep: 'visible' }] }] });
    expect(out).toEqual({ outer: [{ inner: [{ [key]: '[REDACTED]', keep: 'visible' }] }] });
  });

  it('redacts a sensitive key at the top level and inside an empty-array sibling', () => {
    expect(roundTrip({ password: 'fake', list: [] })).toEqual({ password: '[REDACTED]', list: [] });
  });

  it('redacts non-string values under a sensitive key but keeps null and undefined', () => {
    const out = redactSecrets({ password: 12345, secret: { nested: 'fake' }, token: null, cookie: undefined });
    expect(out).toEqual({ password: '[REDACTED]', secret: '[REDACTED]', token: null, cookie: undefined });
  });

  it('keeps every non-sensitive field with its original value and type', () => {
    const input = {
      request_id: 'req-1',
      method: 'POST',
      path: '/api/v1/x',
      status: 201,
      duration_ms: 12.5,
      user_id: 'u-1',
      error_code: 'bad_request',
      token_prefix: 'AbCdEfGhIjKl',
      token_type: 'bearer',
      token_id: 'tok-1',
      flag: true,
      nothing: null,
      password: 'fake',
    };
    expect(redactSecrets(input)).toEqual({ ...input, password: '[REDACTED]' });
  });
});

describe('redactSecrets: shapes in strings', () => {
  it.each([
    [`bad token ${FAKE_PAT}`, 'bad token bk_pat_AbCdEfGhIjKl.[REDACTED]'],
    [`invite ${FAKE_INVITE} failed`, 'invite bk_inv_[REDACTED] failed'],
    [`jwt ${FAKE_JWT} rejected`, 'jwt [REDACTED] rejected'],
    ['GET https://x.test/invites/accept?token=fake123&a=1', 'GET https://x.test/invites/accept?token=[REDACTED]&a=1'],
    ['https://x.test/cb?a=1&access_token=fake123', 'https://x.test/cb?a=1&access_token=[REDACTED]'],
    ['https://x.test/cb?refresh_token=fake123#frag', 'https://x.test/cb?refresh_token=[REDACTED]#frag'],
    ['https://x.test/cb#access_token=fake123&token_type=bearer', 'https://x.test/cb#access_token=[REDACTED]&token_type=bearer'],
    ['https://x.test/cb#token=fake123', 'https://x.test/cb#token=[REDACTED]'],
    ['https://x.test/cb#refresh_token=fake123', 'https://x.test/cb#refresh_token=[REDACTED]'],
  ])('redacts %s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it('redacts two different secrets in one string', () => {
    const out = redactSecrets(`first ${FAKE_PAT} then ${FAKE_INVITE}`) as string;
    expect(out).toBe('first bk_pat_AbCdEfGhIjKl.[REDACTED] then bk_inv_[REDACTED]');
  });

  it('leaves ordinary text and malformed look-alikes readable', () => {
    for (const text of ['plain message', 'bk_pat_short', 'the token was expired', 'eyJ only', 'bk_inv_']) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  it('does not treat eyJ inside a word as a JWT', () => {
    for (const text of ['monkeyJar.config.json', 'open monkeyJar.config.json now', 'xeyJa.b.c', 'a-eyJa.b.c']) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  it('still redacts a JWT after punctuation or a space', () => {
    expect(redactSecrets(`(${FAKE_JWT})`)).toBe('([REDACTED])');
    expect(redactSecrets(`token=${FAKE_JWT}`)).toBe('token=[REDACTED]');
    expect(redactSecrets(`/${FAKE_JWT}`)).toBe('/[REDACTED]');
  });

  it.each(['eyJ', 'eyJ-', 'eyJa.', 'eyJa.b'])('stays linear on a long run of repeated %s', (unit) => {
    const text = unit.repeat(Math.floor(400_000 / unit.length));
    const startedAt = performance.now();
    redactSecrets(text);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });

  it('applies shape redaction to string values under non-sensitive keys', () => {
    expect(redactSecrets({ message: `failed for ${FAKE_PAT}` })).toEqual({ message: 'failed for bk_pat_AbCdEfGhIjKl.[REDACTED]' });
  });
});

describe('redactSecrets: robustness', () => {
  it('survives cycles, marks them, and never mutates the input', () => {
    const input: Record<string, unknown> = { name: 'loop', password: 'fake-pw' };
    input.self = input;
    const before = JSON.stringify({ name: input.name, password: input.password });
    const out = redactSecrets(input) as Record<string, unknown>;
    expect(out.self).toBe('[Circular]');
    expect(out.password).toBe('[REDACTED]');
    expect(JSON.stringify({ name: input.name, password: input.password })).toBe(before);
    expect(input.self).toBe(input);
  });

  it('does not mark a shared non-circular reference as a cycle', () => {
    const shared = { value: 1 };
    expect(redactSecrets({ a: shared, b: shared })).toEqual({ a: { value: 1 }, b: { value: 1 } });
  });

  it('passes null, numbers, booleans and undefined through', () => {
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets(7)).toBe(7);
    expect(redactSecrets(false)).toBe(false);
    expect(redactSecrets(undefined)).toBeUndefined();
  });

  it('redacts the message and stack of an Error without mutating it', () => {
    const error = new Error(`rejected ${FAKE_PAT}`);
    const originalMessage = error.message;
    const out = redactSecrets({ error }) as { error: { name: string, message: string, stack: string } };
    expect(out.error.name).toBe('Error');
    expect(out.error.message).toBe('rejected bk_pat_AbCdEfGhIjKl.[REDACTED]');
    expect(out.error.stack).not.toContain('fakeRemainder000');
    expect(error.message).toBe(originalMessage);
  });

  it('redacts a top-level Error and its cause', () => {
    const error = new Error('outer', { cause: new Error(`inner ${FAKE_INVITE}`) });
    const out = redactSecrets(error) as { cause: { message: string } };
    expect(out.cause.message).toBe('inner bk_inv_[REDACTED]');
  });

  it('keeps a Date serializable as before', () => {
    const date = new Date('2026-12-04T00:00:00.000Z');
    expect(JSON.stringify(redactSecrets({ at: date }))).toBe('{"at":"2026-12-04T00:00:00.000Z"}');
  });

  it('applies an own toJSON before redacting and walks its result', () => {
    const input = { toJSON: () => ({ refresh_token: 'rt-fake-9f3k', ok: 1, message: `x ${FAKE_PAT}` }) };
    const out = JSON.stringify(redactSecrets({ session: input }));
    expect(JSON.parse(out)).toEqual({ session: { refresh_token: '[REDACTED]', ok: 1, message: 'x bk_pat_AbCdEfGhIjKl.[REDACTED]' } });
    expect(out).not.toContain('rt-fake-9f3k');
    expect(out).not.toContain('fakeRemainder000');
  });

  it('applies a prototype toJSON before redacting and walks its result', () => {
    class Session {
      toJSON(): Record<string, unknown> {
        return { password: 'fake-pw', nested: [{ access_token: 'at-fake-1' }], keep: 'visible' };
      }
    }
    const out = JSON.stringify(redactSecrets([new Session()]));
    expect(JSON.parse(out)).toEqual([{ password: '[REDACTED]', nested: [{ access_token: '[REDACTED]' }], keep: 'visible' }]);
    expect(out).not.toContain('fake-pw');
    expect(out).not.toContain('at-fake-1');
  });

  it('walks a toJSON that returns a primitive and one that returns itself', () => {
    expect(redactSecrets({ a: { toJSON: () => `leak ${FAKE_INVITE}` } })).toEqual({ a: 'leak bk_inv_[REDACTED]' });
    const self = { password: 'fake-pw', toJSON() { return this; } };
    const out = JSON.stringify(redactSecrets(self));
    expect(out).toBe('{"password":"[REDACTED]"}');
  });

  it('truncates a structure deeper than the cap instead of overflowing', () => {
    const root: Record<string, unknown> = {};
    let cursor = root;
    for (let i = 0; i < 200; i++) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }
    expect(() => redactSecrets(root)).not.toThrow();
    expect(JSON.stringify(redactSecrets(root))).toContain('[Truncated]');
  });

  it('fails closed instead of throwing when a getter throws', () => {
    const hostile = {
      get boom(): string {
        throw new Error('getter exploded');
      },
    };
    expect(() => redactSecrets(hostile)).not.toThrow();
    expect(redactSecrets(hostile)).toBe('[REDACTION_FAILED]');
  });
});
