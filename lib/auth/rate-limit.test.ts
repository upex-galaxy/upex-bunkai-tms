import { afterAll, describe, expect, it, mock } from 'bun:test';

void mock.module('server-only', () => ({}));
// `process.env` is shared by every file of a one-process `bun test` run, so the
// placeholders below are restored in `afterAll`; leaving them behind made the
// database suites that run later see a fake host and time out against it.
const FAKE_ENV_KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'CRON_SECRET'] as const;
const envBefore = FAKE_ENV_KEYS.map(key => [key, process.env[key]] as const);
process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'https://example.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'anon';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'service-role-test-key';
process.env.CRON_SECRET ??= 'cron-secret-test';
afterAll(() => {
  for (const [key, value] of envBefore) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }
});

const {
  accountWindows,
  checkEmailWindows,
  digestAccount,
  digestSource,
  rateLimitKey,
  rateLimitProfile,
  sourceFromHeaders,
  sourceWindows,
} = await import('./rate-limit');

describe('rate-limit helpers (BK-743)', () => {
  it('builds scope:identifier:step keys', () => {
    expect(rateLimitKey({ scope: 'source', identifier: 'abc', step: 'check-email' })).toBe('source:abc:check-email');
  });

  it('digests the source: stable, salted, never the raw address', () => {
    const d = digestSource('203.0.113.7', 'secret-a');
    expect(d).toBe(digestSource('203.0.113.7', 'secret-a'));
    expect(d).not.toContain('203.0.113.7');
    expect(d).not.toBe(digestSource('203.0.113.7', 'secret-b'));
    expect(d).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads only platform-asserted headers', () => {
    expect(sourceFromHeaders(new Headers({ 'x-vercel-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('1.1.1.1');
    expect(sourceFromHeaders(new Headers({ 'x-real-ip': '3.3.3.3' }))).toBe('3.3.3.3');
    expect(sourceFromHeaders(new Headers({ 'x-forwarded-for': '9.9.9.9' }))).toBe('unknown');
  });

  it('digests the account email: normalised, salted, distinct from a source digest (BK-1828)', () => {
    const d = digestAccount('User@X.com', 'secret-a');
    expect(d).toBe(digestAccount('  user@x.com ', 'secret-a'));
    expect(d).not.toContain('user@x.com');
    expect(d).not.toBe(digestAccount('user@x.com', 'secret-b'));
    expect(d).not.toBe(digestSource('user@x.com', 'secret-a'));
    expect(d).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('rate-limit profile by environment (BK-3212)', () => {
  const production = { VERCEL_ENV: 'production', NODE_ENV: 'production' };
  const staging = { VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: 'staging', NODE_ENV: 'production' };

  it('keeps the production thresholds exactly', () => {
    expect(rateLimitProfile(production)).toBe('production');
    expect(sourceWindows(production)).toEqual([{ windowSeconds: 60, max: 10 }, { windowSeconds: 3600, max: 60 }]);
    expect(accountWindows(production)).toEqual([{ windowSeconds: 900, max: 10 }]);
    expect(checkEmailWindows(production)).toEqual([{ windowSeconds: 60, max: 10 }, { windowSeconds: 3600, max: 60 }]);
  });

  it('relaxes staging (preview deployment targeting the staging environment)', () => {
    expect(rateLimitProfile(staging)).toBe('relaxed');
    expect(accountWindows(staging)[0].max).toBe(100);
    expect(sourceWindows(staging)).toEqual([{ windowSeconds: 60, max: 120 }, { windowSeconds: 3600, max: 1200 }]);
    expect(checkEmailWindows(staging)).toEqual(sourceWindows(staging));
  });

  it('relaxes local dev only when no Vercel environment is set', () => {
    expect(rateLimitProfile({ NODE_ENV: 'development' })).toBe('relaxed');
    expect(rateLimitProfile({ VERCEL_ENV: 'development', NODE_ENV: 'development' })).toBe('production');
  });

  it('falls back to production for an unknown or missing environment', () => {
    expect(rateLimitProfile({})).toBe('production');
    expect(rateLimitProfile({ NODE_ENV: 'production' })).toBe('production');
    expect(rateLimitProfile({ VERCEL_ENV: 'staging', NODE_ENV: 'production' })).toBe('production');
    expect(rateLimitProfile({ VERCEL_ENV: '', NODE_ENV: 'development' })).toBe('production');
    expect(rateLimitProfile({ VERCEL_ENV: 'preview', NODE_ENV: 'production' })).toBe('production');
    expect(rateLimitProfile({ VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: 'qa', NODE_ENV: 'production' })).toBe('production');
    expect(rateLimitProfile({ VERCEL_ENV: 'production', VERCEL_TARGET_ENV: 'staging', NODE_ENV: 'production' })).toBe('production');
    expect(sourceWindows({ VERCEL_ENV: 'qa' })).toEqual(sourceWindows(production));
  });

  it('keeps production keys unchanged and namespaces relaxed keys apart', () => {
    const parts = { scope: 'account', identifier: 'abc', step: 'signin' };
    expect(rateLimitKey(parts, production)).toBe('account:abc:signin');
    expect(rateLimitKey(parts, staging)).toBe('relaxed:account:abc:signin');
    expect(rateLimitKey(parts, staging)).not.toBe(rateLimitKey(parts, production));
  });
});
