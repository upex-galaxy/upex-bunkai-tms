export type SignOutAction = 'here' | 'everywhere';

export type SessionProbe = 'alive' | 'ended' | 'unknown';

export type SignOutFlash
  = | { kind: 'everywhere', revoked: number | null }
    | { kind: 'ended' }
    | { kind: 'unconfirmed' };

export type SignOutResult
  = | { status: 'left' }
    | { status: 'stayed', message: string };

export const SIGN_OUT_ENDPOINT = '/api/v1/auth/sign-out';
export const SIGN_OUT_FLASH_KEY = 'bunkai.sign-out-flash';

export const SIGN_OUT_RETRY_MESSAGE = 'Sign-out did not complete. You are still signed in. Try again.';
export const SIGN_OUT_UNKNOWN_MESSAGE = 'Bunkai could not confirm whether you were signed out. Reload the page to check.';

const TOKENS_CHECK = 'Sign in and check Settings > Tokens.';

const SESSION_GONE_STATUSES = new Set([401, 403, 404]);

export interface FlashStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface SignOutDeps {
  post: (body: { revoke_pats?: true }) => Promise<Response>
  probeSession: () => Promise<SessionProbe>
  signOutLocal: () => Promise<unknown>
  navigate: (path: string) => void
  storage: () => FlashStorage | null
}

export function formatSignOutFlash(flash: SignOutFlash): string {
  if (flash.kind === 'unconfirmed') {
    return `You were signed out everywhere, but Bunkai could not confirm that every token was revoked. ${TOKENS_CHECK}`;
  }
  if (flash.kind === 'ended') {
    return `Your session had already ended. Bunkai could not confirm that your tokens were revoked. ${TOKENS_CHECK}`;
  }
  if (flash.revoked === null) {
    return 'You were signed out everywhere.';
  }
  const noun = flash.revoked === 1 ? 'token was' : 'tokens were';
  return `You were signed out everywhere. ${flash.revoked} ${noun} revoked.`;
}

export function classifyUserProbe(
  data: { user: unknown } | null,
  error: { status?: number, name?: string } | null,
): SessionProbe {
  if (data?.user) {
    return 'alive';
  }
  if (!error) {
    return 'ended';
  }
  if (error.name === 'AuthSessionMissingError' || SESSION_GONE_STATUSES.has(error.status ?? 0)) {
    return 'ended';
  }
  return 'unknown';
}

function parseRevoked(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function isFlash(value: unknown): value is SignOutFlash {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const flash = value as { kind?: unknown, revoked?: unknown };
  if (flash.kind === 'ended' || flash.kind === 'unconfirmed') {
    return true;
  }
  return flash.kind === 'everywhere' && (flash.revoked === null || parseRevoked(flash.revoked) !== null);
}

function writeFlash(storage: FlashStorage | null, flash: SignOutFlash | null): void {
  if (!storage) {
    return;
  }
  try {
    if (flash) {
      storage.setItem(SIGN_OUT_FLASH_KEY, JSON.stringify(flash));
    }
    else {
      storage.removeItem(SIGN_OUT_FLASH_KEY);
    }
  }
  catch {
    // Storage can be blocked; the outcome message is a convenience, not part of the sign-out.
  }
}

export function readSignOutFlash(storage: FlashStorage | null): SignOutFlash | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(SIGN_OUT_FLASH_KEY);
    storage.removeItem(SIGN_OUT_FLASH_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return isFlash(parsed) ? parsed : null;
  }
  catch {
    return null;
  }
}

export function browserFlashStorage(): FlashStorage | null {
  try {
    return window.sessionStorage;
  }
  catch {
    return null;
  }
}

async function leave(flash: SignOutFlash | null, deps: SignOutDeps): Promise<SignOutResult> {
  writeFlash(deps.storage(), flash);
  try {
    await deps.signOutLocal();
  }
  catch {
    // The server already ended the session; a failed local cleanup must not strand the person on a dead page.
  }
  deps.navigate('/login');
  return { status: 'left' };
}

export async function runSignOut(action: SignOutAction, deps: SignOutDeps): Promise<SignOutResult> {
  const everywhere = action === 'everywhere';

  let response: Response | null = null;
  try {
    response = await deps.post(everywhere ? { revoke_pats: true } : {});
  }
  catch {
    response = null;
  }

  if (response?.ok) {
    if (!everywhere) {
      return leave(null, deps);
    }
    const body = (await response.json().catch(() => null)) as { revoked_pats?: unknown } | null;
    return leave({ kind: 'everywhere', revoked: parseRevoked(body?.revoked_pats) }, deps);
  }

  if (response?.status === 401) {
    return leave(everywhere ? { kind: 'ended' } : null, deps);
  }

  const probe = await deps.probeSession();
  if (probe === 'alive') {
    return { status: 'stayed', message: SIGN_OUT_RETRY_MESSAGE };
  }
  if (probe === 'ended') {
    return leave(everywhere ? { kind: 'unconfirmed' } : null, deps);
  }
  return { status: 'stayed', message: SIGN_OUT_UNKNOWN_MESSAGE };
}

export async function postSignOut(body: { revoke_pats?: true }): Promise<Response> {
  return fetch(SIGN_OUT_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
