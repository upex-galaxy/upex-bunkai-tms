import * as nodeCrypto from 'node:crypto';
import { describe, expect, it, mock, spyOn } from 'bun:test';

void mock.module('server-only', () => ({}));
const { bearerCredentials, hashesMatch, requireBearerToken } = await import('@lib/api/middleware/bearer');

const DIGEST = nodeCrypto.createHash('sha256').update('bk-2441-secret').digest('hex');

function flipHexAt(hex: string, index: number): string {
  const flipped = hex[index] === '0' ? '1' : '0';
  return `${hex.slice(0, index)}${flipped}${hex.slice(index + 1)}`;
}

describe('BK-2441 hashesMatch', () => {
  it('matches identical SHA-256 hex digests', () => {
    expect(hashesMatch(DIGEST, DIGEST)).toBe(true);
  });

  it('rejects digests that differ only in the first or only in the last character', () => {
    expect(hashesMatch(flipHexAt(DIGEST, 0), DIGEST)).toBe(false);
    expect(hashesMatch(flipHexAt(DIGEST, DIGEST.length - 1), DIGEST)).toBe(false);
  });

  it('reports no match, without throwing, for a stored hash that is absent or malformed', () => {
    for (const stored of [undefined, null, '', DIGEST.slice(0, 62), `${DIGEST}0`, `${DIGEST}00`, 'z'.repeat(64), `${DIGEST.slice(0, 63)}z`, DIGEST.toUpperCase()]) {
      expect({ stored, match: hashesMatch(stored, DIGEST) }).toEqual({ stored, match: false });
    }
  });

  it('compares the decoded 32-byte digests with crypto.timingSafeEqual', () => {
    const spy = spyOn(nodeCrypto, 'timingSafeEqual');
    try {
      expect(hashesMatch(DIGEST, DIGEST)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      const [stored, expected] = spy.mock.calls[0] as [Buffer, Buffer];
      expect([stored.length, expected.length]).toEqual([32, 32]);
      expect(stored.toString('hex')).toBe(DIGEST);
    }
    finally {
      spy.mockRestore();
    }
  });
});

describe('BK-2643 bearerCredentials', () => {
  it('treats the Bearer scheme in any letter case as a Bearer attempt, with or without a token', () => {
    expect(bearerCredentials('Bearer')).toBe('');
    expect(bearerCredentials('Bearer ')).toBe('');
    expect(bearerCredentials('bearer   ')).toBe('');
    expect(bearerCredentials('BEARER')).toBe('');
    expect(bearerCredentials('Bearer bk_pat_x.y')).toBe('bk_pat_x.y');
    expect(bearerCredentials('bearer bk_pat_x.y')).toBe('bk_pat_x.y');
    expect(bearerCredentials('Bearer    bk_pat_x.y  ')).toBe('bk_pat_x.y');
    expect(bearerCredentials('Bearer\tbk_pat_x.y')).toBe('bk_pat_x.y');
    expect(bearerCredentials('Bearer,bk_pat_x.y')).toBe(',bk_pat_x.y');
    expect(bearerCredentials('Bearer=')).toBe('=');
  });

  it('returns null when no Bearer scheme was sent', () => {
    expect(bearerCredentials(null)).toBeNull();
    expect(bearerCredentials('')).toBeNull();
    expect(bearerCredentials('Basic dXNlcjpwYXNz')).toBeNull();
    expect(bearerCredentials('Bearerish token')).toBeNull();
    expect(bearerCredentials('Bearer-x token')).toBeNull();
    expect(bearerCredentials('Token Bearer')).toBeNull();
  });
});

describe('BK-2643 requireBearerToken', () => {
  async function codeFor(authorization: string): Promise<string | undefined> {
    try {
      await requireBearerToken(new Request('https://app.test/api/v1/ping', { headers: { authorization } }));
      return undefined;
    }
    catch (error) {
      return (error as { code?: string }).code;
    }
  }

  it('answers unauthorized for an empty or malformed Bearer value before any lookup', async () => {
    for (const authorization of ['Bearer ', 'Bearer', 'bearer ', 'Bearer not-a-pat', 'bearer bk_pat_short.x', 'Bearer bk_pat_', 'Bearer,bk_pat_x.y', 'Bearer a, Bearer b']) {
      expect({ authorization, code: await codeFor(authorization) }).toEqual({ authorization, code: 'unauthorized' });
    }
  });
});
