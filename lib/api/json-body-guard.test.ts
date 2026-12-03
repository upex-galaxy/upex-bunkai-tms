import { readFileSync } from 'node:fs';
import { describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));

const { withApiHandler } = await import('@lib/api/handler');
const { ApiError } = await import('@lib/api/error-envelope');
const { hasUnstorableCharacter } = await import('@lib/utils/storable-text');
const { findUnstorableString } = await import('@lib/api/json-body-guard');

const NUL = String.fromCharCode(0);
const LONE_HIGH = String.fromCharCode(0xD800);
const LONE_LOW = String.fromCharCode(0xDC00);

function bodyRequest(raw: string, contentType: string | null = 'application/json', method = 'POST'): NextRequest {
  return new NextRequest('http://localhost/api/v1/probe', {
    method,
    headers: contentType === null ? {} : { 'content-type': contentType },
    body: raw,
  });
}

const jsonRequest = (raw: string): NextRequest => bodyRequest(raw);

const echo = withApiHandler(async (request) => {
  const body = await request.json();
  return Response.json({ received: body });
}, { auth: 'public' });

describe('findUnstorableString', () => {
  it('returns null for storable text including emoji pairs, tabs and line breaks', () => {
    expect(findUnstorableString({ a: 'ok \u{1F600}\t\r\n', b: [1, true, null, { c: 'x' }] })).toBeNull();
  });

  it('names the JSON path of a NUL inside nested objects and arrays', () => {
    expect(findUnstorableString({ steps: [{ title: 'a' }, { title: `x${NUL}` }] })).toEqual({ path: ['steps', 1, 'title'], reason: 'value' });
  });

  it('flags lone high and lone low surrogates but not a valid pair', () => {
    expect(findUnstorableString({ a: LONE_HIGH })?.path).toEqual(['a']);
    expect(findUnstorableString({ a: LONE_LOW })?.path).toEqual(['a']);
    expect(findUnstorableString({ a: '\u{1F600}' })).toBeNull();
  });

  it('flags an object key carrying a NUL and reports the parent path', () => {
    expect(findUnstorableString({ outer: { [`k${NUL}`]: 1 } })).toEqual({ path: ['outer'], reason: 'key' });
  });

  it('flags a top-level string body', () => {
    expect(findUnstorableString(`a${NUL}`)).toEqual({ path: [], reason: 'value' });
  });

  it('handles a 100000-deep nesting without overflowing the stack', () => {
    let deep: unknown = `x${NUL}`;
    for (let i = 0; i < 100000; i++) { deep = [deep]; }
    expect(findUnstorableString(deep)?.path.length).toBe(100000);
  });
});

describe('hasUnstorableCharacter', () => {
  it('flags NUL and lone surrogates and accepts pairs, tabs and line breaks', () => {
    expect(hasUnstorableCharacter(`a${NUL}`)).toBe(true);
    expect(hasUnstorableCharacter(`a${LONE_HIGH}b`)).toBe(true);
    expect(hasUnstorableCharacter(`a${LONE_LOW}b`)).toBe(true);
    expect(hasUnstorableCharacter(`${LONE_LOW}${LONE_HIGH}`)).toBe(true);
    expect(hasUnstorableCharacter('\u{1F600}\t\r\n')).toBe(false);
  });
});

describe('withApiHandler JSON body guard', () => {
  it('answers 422 validation_failed with the issue path for a NUL in a string field', async () => {
    const response = await echo(jsonRequest(JSON.stringify({ title: 'a', nested: { note: `x${NUL}y` } })));
    const body = await response.json();
    expect(response.status).toBe(422);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details.issues[0].path).toEqual(['nested', 'note']);
  });

  it('answers 422 for a lone surrogate sent as a JSON escape', async () => {
    const response = await echo(jsonRequest('{"title":"\\ud800"}'));
    expect(response.status).toBe(422);
    expect((await response.json()).error.details.issues[0].path).toEqual(['title']);
  });

  it('answers 422 for a NUL sent as a JSON escape inside an object key', async () => {
    expect((await echo(jsonRequest('{"a\\u0000b":1}'))).status).toBe(422);
  });

  it.each([['text/plain'], ['application/x-www-form-urlencoded'], [null], ['application/octet-stream']])('answers 422 when the content type is %p, because the route parses anyway', async (contentType) => {
    const response = await echo(bodyRequest('{"title":"a\\u0000"}', contentType));
    expect(response.status).toBe(422);
  });

  it('covers a route that reads text() and parses it itself', async () => {
    const viaText = withApiHandler(async request => Response.json({ parsed: JSON.parse(await request.text()) }), { auth: 'public' });
    expect((await viaText(bodyRequest('{"a":"\\ud800"}', 'text/plain'))).status).toBe(422);
    expect((await viaText(bodyRequest('{"a":"ok"}', null))).status).toBe(200);
  });

  it('covers a clone read by the route', async () => {
    const viaClone = withApiHandler(async request => Response.json(await request.clone().json()), { auth: 'public' });
    expect((await viaClone(bodyRequest('{"a":"\\u0000"}'))).status).toBe(422);
  });

  it('keeps 422 when the route turns a failed json() into its own bad_request', async () => {
    const swallowing = withApiHandler(async (request) => {
      await request.json().catch(() => {
        throw new ApiError('bad_request', 'Request body must be valid JSON.');
      });
      return Response.json({});
    }, { auth: 'public' });
    const response = await swallowing(jsonRequest('{"a":"\\u0000"}'));
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('validation_failed');
    expect((await swallowing(jsonRequest('{broken'))).status).toBe(400);
  });

  it('runs the route\'s own rate limiter before the refusal, so a refused body still spends budget', async () => {
    let spent = 0;
    const limited = withApiHandler(async (request) => {
      spent++;
      await request.json();
      return Response.json({});
    }, { auth: 'public' });
    expect((await limited(jsonRequest('{"a":"\\u0000"}'))).status).toBe(422);
    expect((await limited(jsonRequest('{"a":"\\ud800"}'))).status).toBe(422);
    expect(spent).toBe(2);
  });

  it('lets valid emoji, tabs and line breaks through and the handler reads the body', async () => {
    const response = await echo(jsonRequest(JSON.stringify({ title: 'hi \u{1F600}\t\n' })));
    expect(response.status).toBe(200);
    expect((await response.json()).received.title).toBe('hi \u{1F600}\t\n');
  });

  it('leaves malformed JSON to the route', async () => {
    expect((await echo(jsonRequest('{not json'))).status).not.toBe(422);
  });

  it('does not buffer or scan a body the route reads as a stream', async () => {
    const upload = withApiHandler(async (request) => {
      const bytes = new Uint8Array(await new Response(request.body).arrayBuffer());
      return Response.json({ length: bytes.length });
    }, { auth: 'public' });
    const response = await upload(new NextRequest('http://localhost/api/v1/probe', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array([0, 1, 0, 2]),
    }));
    expect(response.status).toBe(200);
    expect((await response.json()).length).toBe(4);
  });

  it('lets a rawBody route read a body holding those characters untouched', async () => {
    const raw = withApiHandler(async request => Response.json({ text: await request.text() }), { auth: 'public', rawBody: true });
    const response = await raw(jsonRequest('{"a":"\\u0000"}'));
    expect(response.status).toBe(200);
    expect((await response.json()).text).toBe('{"a":"\\u0000"}');
  });

  it('ignores bodiless methods', async () => {
    const get = await echo(new NextRequest('http://localhost/api/v1/probe', { method: 'GET' }));
    expect(get.status).not.toBe(422);
  });
});

describe('route wiring', () => {
  const read = (path: string): string => readFileSync(path, 'utf8');

  it('keeps the Stripe webhook on rawBody, since the signature covers the exact bytes', () => {
    expect(read('app/api/v1/billing/webhook/route.ts')).toMatch(/auth:\s*'public',\s*rawBody:\s*true/);
  });

  it.each(['check-email', 'signin', 'confirm'])('auth/%s spends the source rate limit before it reads the body', (name) => {
    const source = read(`app/api/v1/auth/${name}/route.ts`);
    const limiter = source.search(/enforce(?:Source)?RateLimit\(/);
    const reader = source.search(/request\.(?:json|text)\(/);
    expect(limiter).toBeGreaterThan(-1);
    expect(limiter).toBeLessThan(reader);
  });
});
