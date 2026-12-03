import { timingSafeEqual } from 'node:crypto';
import { ApiError } from '@lib/api/error-envelope';
import { createAdminClient } from '@lib/supabase/admin';
import 'server-only';

// Bearer-token authentication for CLI + AI-agent traffic.
//
// Tokens are issued via POST /api/v1/tokens. The raw secret returned to the
// caller is `bk_pat_<prefix>.<secret>`; we store SHA-256(secret) in
// `access_tokens.hash` and the first 12 chars of `secret` in
// `access_tokens.token_prefix` for an O(1) index lookup before the constant-
// time hash compare.
//
// All failures collapse to ApiError('unauthorized') — never leak which check
// failed (missing header vs malformed shape vs unknown prefix vs hash mismatch
// vs revoked vs expired). Standard auth-style uniform 401.

const BEARER_SCHEME = 'bearer';
const TOKEN_CHAR = /[\w!#$%&'*+.^`|~-]/;
const TOKEN_FAMILY_PREFIX = 'bk_pat_';
const TOKEN_PREFIX_LENGTH = 12;
const SHA256_HEX_LENGTH = 64;
const SHA256_BYTE_LENGTH = 32;

export interface BearerContext {
  userId: string
  workspaceId: string | null
  scopes: string[]
  tokenId: string
}

// Fetch strips the trailing space of an empty Bearer header, so the bare scheme must still count as a Bearer attempt.
export function bearerCredentials(header: string | null): string | null {
  const value = header?.trim() ?? '';
  if (value.slice(0, BEARER_SCHEME.length).toLowerCase() !== BEARER_SCHEME || TOKEN_CHAR.test(value.charAt(BEARER_SCHEME.length))) {
    return null;
  }
  return value.slice(BEARER_SCHEME.length).trim();
}

export async function requireBearerToken(request: Request): Promise<BearerContext> {
  const raw = bearerCredentials(request.headers.get('authorization'));
  if (!raw) {
    throw new ApiError('unauthorized', 'Missing or invalid Authorization header.');
  }

  if (!raw.startsWith(TOKEN_FAMILY_PREFIX)) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  const body = raw.slice(TOKEN_FAMILY_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  const prefix = body.slice(0, dotIdx);
  const remainder = body.slice(dotIdx + 1);
  if (prefix.length !== TOKEN_PREFIX_LENGTH || remainder.length === 0) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  // The dot in `bk_pat_<prefix>.<remainder>` is a visual separator that
  // makes the prefix-indexed lookup possible. The minting code (lib/api/pat.ts
  // and the legacy POST /api/v1/tokens handler) hashes the FULL base64url
  // secret BEFORE splitting it — so the verify side must reconstruct that
  // full secret (prefix + remainder) before comparing. The earlier impl
  // hashed only `remainder` here, which silently never matched and produced
  // a 401 "Invalid token" on every Bearer call.
  const fullSecret = `${prefix}${remainder}`;

  const admin = createAdminClient();

  // Look up by indexed token_prefix. Multiple rows would mean a prefix
  // collision (12 chars of base64url = ~72 bits of entropy — astronomically
  // unlikely); we still iterate so a hypothetical collision does not lock
  // both tokens out.
  const { data: candidates, error } = await admin
    .from('access_tokens')
    .select('id, user_id, workspace_id, scopes, expires_at, revoked_at')
    .eq('token_prefix', prefix)
    .limit(5);

  if (error || !candidates || candidates.length === 0) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  // The hash lives in a sibling table (access_token_secrets) so QA/analytics
  // roles with read access to access_tokens cannot read it. Fetch the hashes
  // for the candidate ids and compare in JS.
  const { data: secrets, error: secretError } = await admin
    .from('access_token_secrets')
    .select('token_id, hash')
    .in('token_id', candidates.map(row => row.id));

  if (secretError || !secrets) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  const hashByToken = new Map(secrets.map(row => [row.token_id, row.hash]));
  const expectedHash = await sha256Hex(fullSecret);
  const now = Date.now();

  const match = candidates.find((row) => {
    if (!hashesMatch(hashByToken.get(row.id), expectedHash)) { return false; }
    if (row.revoked_at !== null) { return false; }
    if (row.expires_at !== null && Date.parse(row.expires_at) < now) { return false; }
    return true;
  });

  if (!match) {
    throw new ApiError('unauthorized', 'Invalid token.');
  }

  // Fire-and-forget last_used_at update. Never fail the request because the
  // log write failed (network blip, RLS quirk, anything).
  void touchLastUsed(match.id);

  return {
    userId: match.user_id,
    workspaceId: match.workspace_id,
    scopes: match.scopes ?? [],
    tokenId: match.id,
  };
}

export function hashesMatch(storedHex: string | null | undefined, expectedHex: string): boolean {
  if (typeof storedHex !== 'string' || storedHex.length !== SHA256_HEX_LENGTH) {
    return false;
  }
  const stored = Buffer.from(storedHex, 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  if (stored.length !== SHA256_BYTE_LENGTH || expected.length !== SHA256_BYTE_LENGTH) {
    return false;
  }
  return timingSafeEqual(stored, expected);
}

export function requireScope(ctx: BearerContext, scope: string): void {
  if (!ctx.scopes.includes(scope)) {
    throw new ApiError('forbidden', `Token missing required scope: ${scope}`);
  }
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function touchLastUsed(tokenId: string): Promise<void> {
  try {
    const admin = createAdminClient();
    await admin
      .from('access_tokens')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', tokenId);
  }
  catch {
    // Swallow. Auth must not fail because of the log update.
  }
}
