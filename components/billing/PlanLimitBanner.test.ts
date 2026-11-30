import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';

// BK-232 PlanLimitBanner: copy per state, the owner/non-owner split and
// session-scoped dismissal. happy-dom is registered per file before React loads.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PlanLimitBanner, dismissalKey } = await import('@components/billing/PlanLimitBanner');

type Props = Parameters<typeof PlanLimitBanner>[0];

const OWNERS = [{ user_id: 'u-1', email: 'mateo@acme.test' }];
const cloud40: Props = { workspaceId: 'ws-1', resource: 'projects', state: 'warning', used: 40, limit: 50, planName: 'Cloud', isOwner: false, owners: OWNERS };

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

function mount(props: Props) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(createElement(PlanLimitBanner, props)); });
  mounted.push({ container, root });
  return container;
}

function id(container: HTMLElement, testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => {
  mounted.forEach(({ container, root }) => { act(() => { root.unmount(); }); container.remove(); });
  mounted = [];
});

describe('PlanLimitBanner copy', () => {
  test('approaching: says 40 of 50 projects used, how many remain and that nothing is blocked', () => {
    const c = mount(cloud40);
    expect(id(c, 'plan-limit-banner')?.getAttribute('role')).toBe('status');
    expect(id(c, 'plan-limit-banner-title')?.textContent).toBe('Approaching plan limit');
    expect(id(c, 'plan-limit-banner-usage')?.textContent).toBe('40 of 50 projects used');
    expect(id(c, 'plan-limit-banner-body')?.textContent).toContain('You can still create 10 more. Nothing is blocked yet.');
  });

  test('over the cap: names the oldest projects as read-only and never claims they are untouched', () => {
    const c = mount({ ...cloud40, state: 'limit-reached', planName: 'Community', used: 4, limit: 3 });
    const body = id(c, 'plan-limit-banner-body')?.textContent ?? '';
    expect(id(c, 'plan-limit-banner-usage')?.textContent).toBe('4 of 3 projects used');
    expect(body).toContain('Your oldest project is read-only. It stays viewable and nothing was deleted.');
    expect(body).toContain('Creating a new project is blocked until the plan has room.');
    expect(body).not.toContain('untouched');
  });

  test('two over the cap: counts the read-only projects', () => {
    const c = mount({ ...cloud40, state: 'limit-reached', planName: 'Community', used: 5, limit: 3 });
    expect(id(c, 'plan-limit-banner-body')?.textContent).toContain('Your 2 oldest projects are read-only. They stay viewable and nothing was deleted.');
  });

  test('at the cap: a non-blocking notice that existing projects are untouched', () => {
    const c = mount({ ...cloud40, state: 'limit-reached', planName: 'Community', used: 3, limit: 3 });
    expect(id(c, 'plan-limit-banner-title')?.textContent).toBe('Project limit reached');
    expect(id(c, 'plan-limit-banner-usage')?.textContent).toBe('3 of 3 projects used');
    expect(id(c, 'plan-limit-banner-body')?.textContent).toContain('Your existing projects are untouched');
    expect(id(c, 'plan-limit-banner-body')?.textContent).toContain('on the Community plan');
  });
});

describe('PlanLimitBanner for seats (BK-1734)', () => {
  test('approaching: counts seats and says how many teammates can still be invited', () => {
    const c = mount({ ...cloud40, resource: 'seats', used: 4, limit: 5, planName: 'Community' });
    expect(id(c, 'plan-limit-banner')?.getAttribute('data-resource')).toBe('seats');
    expect(id(c, 'plan-limit-banner-usage')?.textContent).toBe('4 of 5 seats used');
    expect(id(c, 'plan-limit-banner-body')?.textContent).toContain('You can still invite 1 more. Nothing is blocked yet. A pending invitation holds a seat until it is accepted, revoked or expires.');
  });

  test('over the cap: no member is ever called read-only, and inviting is what is blocked', () => {
    const c = mount({ ...cloud40, resource: 'seats', state: 'limit-reached', used: 7, limit: 5, planName: 'Community' });
    const body = id(c, 'plan-limit-banner-body')?.textContent ?? '';
    expect(id(c, 'plan-limit-banner-title')?.textContent).toBe('Seat limit reached');
    expect(body).not.toContain('read-only');
    expect(body).toContain('revoking an invitation or removing a member frees one');
    expect(body).toContain('Inviting a new teammate is blocked until the plan has room.');
  });
});

describe('PlanLimitBanner roles', () => {
  test('owner gets an Upgrade plan link to the billing upgrade flow', () => {
    const c = mount({ ...cloud40, isOwner: true });
    expect(id(c, 'plan-limit-banner-upgrade')?.getAttribute('href')).toBe('/settings/billing/upgrade');
    expect(id(c, 'plan-limit-banner-owner')).toBeNull();
  });

  test('a non-owner is told the owner and sees no upgrade or checkout link', () => {
    const c = mount(cloud40);
    expect(id(c, 'plan-limit-banner-owner')?.textContent).toBe('Ask mateo@acme.test, the workspace owner, to upgrade.');
    expect(id(c, 'plan-limit-banner-upgrade')).toBeNull();
    expect(c.querySelector('a')).toBeNull();
  });
});

describe('PlanLimitBanner dismissal', () => {
  test('dismiss hides it, persists for the session, and it stays hidden on remount', () => {
    const c = mount(cloud40);
    act(() => { id(c, 'plan-limit-banner-dismiss')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(id(c, 'plan-limit-banner')).toBeNull();
    expect(window.sessionStorage.getItem(dismissalKey('ws-1', 'projects', 'warning'))).toBe('1');
    expect(id(mount(cloud40), 'plan-limit-banner')).toBeNull();
  });

  test('a dismissed approaching banner does not hide the later limit-reached notice', () => {
    window.sessionStorage.setItem(dismissalKey('ws-1', 'projects', 'warning'), '1');
    expect(id(mount({ ...cloud40, state: 'limit-reached', used: 50 }), 'plan-limit-banner')).not.toBeNull();
  });

  test('dismissal is scoped to the workspace', () => {
    window.sessionStorage.setItem(dismissalKey('ws-1', 'projects', 'warning'), '1');
    expect(id(mount({ ...cloud40, workspaceId: 'ws-2' }), 'plan-limit-banner')).not.toBeNull();
  });
});
