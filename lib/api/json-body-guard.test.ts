import { describe, expect, it, mock } from 'bun:test';
import { NextRequest } from 'next/server';

void mock.module('server-only', () => ({}));

const { withApiHandler } = await import('@lib/api/handler');
const { findUnstorableString } = await import('@lib/api/json-body-guard');

const NUL = String.fromCharCode(0);
const LONE_HIGH = String.fromCharCode(0xD800);
const LONE_LOW = String.fromCharCode(0xDC00);

function jsonRequest(raw: string, method = 'POST', contentType = 'application/json'): NextRequest {
  return new NextRequest('http://localhost/api/v1/probe', {
    method,
    headers: { 'content-type': contentType },
    body: raw,
  });
}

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
    const response = await echo(jsonRequest('{"a\\u0000b":1}'));
    expect(response.status).toBe(422);
  });

  it('lets valid emoji, tabs and line breaks through and the handler can still read the body', async () => {
    const response = await echo(jsonRequest(JSON.stringify({ title: 'hi \u{1F600}\t\n' })));
    expect(response.status).toBe(200);
    expect((await response.json()).received.title).toBe('hi \u{1F600}\t\n');
  });

  it('leaves malformed JSON to the route', async () => {
    const response = await echo(jsonRequest('{not json'));
    expect(response.status).not.toBe(422);
  });

  it('ignores non-JSON content types and bodiless methods', async () => {
    const multipart = await echo(jsonRequest(`a${NUL}`, 'POST', 'text/plain'));
    expect(multipart.status).not.toBe(422);
    const get = await echo(new NextRequest('http://localhost/api/v1/probe', { method: 'GET' }));
    expect(get.status).not.toBe(422);
  });
});
