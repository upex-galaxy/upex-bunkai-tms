import { describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));

const { withApiHandler } = await import('@lib/api/handler');
const { ApiError } = await import('@lib/api/error-envelope');
const { queryStringRefusal } = await import('@lib/api/query-string-guard');
const { isUnstorableTextFailure } = await import('@lib/api/unstorable-db-error');

const get = (query: string): NextRequest => new NextRequest(`http://localhost/api/v1/probe${query}`);

const probe = withApiHandler(() => Response.json({ ok: true }), { auth: 'public' });

describe('queryStringRefusal', () => {
  it('accepts plain text, emoji, empty values and repeated keys', () => {
    expect(queryStringRefusal(new URLSearchParams('q=hello%20world&q=%F0%9F%98%80&tag='))).toBeNull();
  });

  it('refuses a decoded NUL in a value and names the parameter', () => {
    const refusal = queryStringRefusal(new URLSearchParams('q=a%00b'));
    expect(refusal?.code).toBe('validation_failed');
    expect(refusal?.status).toBe(422);
    expect(refusal?.details).toEqual({ issues: [expect.objectContaining({ path: ['q'] })] });
  });

  it('refuses a NUL in a key', () => {
    expect(queryStringRefusal(new URLSearchParams('a%00b=1'))?.code).toBe('validation_failed');
  });

  it('lets an invalid UTF-8 escape through because the URL parser already turns it into U+FFFD', () => {
    expect(queryStringRefusal(new URLSearchParams('q=%ED%A0%80'))).toBeNull();
  });
});

describe('withApiHandler query guard', () => {
  it('answers 422 validation_failed instead of reaching the handler', async () => {
    const response = await probe(get('?q=a%00b'));
    expect(response.status).toBe(422);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe('validation_failed');
  });

  it('never calls the handler when the guard refuses', async () => {
    const handler = mock(() => Response.json({ ok: true }));
    const response = await withApiHandler(handler, { auth: 'public' })(get('?q=a%00b'));
    expect(response.status).toBe(422);
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a storable query through', async () => {
    expect((await probe(get('?q=caf%C3%A9&tag=smoke'))).status).toBe(200);
  });
});

describe('PostgREST unstorable-text backstop', () => {
  const failing = (error: unknown) => withApiHandler(() => {
    throw error;
  }, { auth: 'public' });

  it('maps a raw 22P05 error to 422 validation_failed', async () => {
    const response = await failing({ code: '22P05', message: 'untranslatable character' })(get(''));
    expect(response.status).toBe(422);
  });

  it('keeps a generic PGRST102 invalid-json error at its own status', async () => {
    const response = await failing({ code: 'PGRST102', message: 'Empty or invalid json' })(get(''));
    expect(response.status).toBe(500);
  });

  it('maps a PGRST102 whose details name the unicode problem', async () => {
    const response = await failing({ code: 'PGRST102', message: 'Invalid json', details: 'unsupported Unicode escape sequence \\u0000' })(get(''));
    expect(response.status).toBe(422);
  });

  it('maps a mapper-wrapped 22P05 internal_error to 422 validation_failed', async () => {
    const response = await failing(new ApiError('internal_error', 'unsupported Unicode escape sequence'))(get(''));
    expect(response.status).toBe(422);
    const body = await response.json() as { error: { code: string, message: string } };
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.message).not.toContain('Unicode');
  });

  it('keeps an unrelated internal_error at 500', async () => {
    expect((await failing(new ApiError('internal_error', 'boom'))(get(''))).status).toBe(500);
  });

  it('never rewrites a non-internal ApiError that mentions the text', () => {
    expect(isUnstorableTextFailure(new ApiError('conflict', 'unsupported Unicode escape sequence'))).toBe(false);
  });
});
