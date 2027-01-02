import type { ActivityItem, ActivityPage } from './ActivityView';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

// happy-dom with a stubbed fetch: proves the focus call, not live-UI scrolling.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushed: string[] = [];
const router = { push: (href: string) => { pushed.push(href); } };
void mock.module('next/navigation', () => ({ useRouter: () => router }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ActivityView } = await import('./ActivityView');

function item(n: number): ActivityItem {
  return {
    id: `item-${n}`,
    entity_type: 'project',
    action: 'project.created',
    action_label: 'Created project',
    actor: { user_id: null, email: null },
    item: { label: `Project ${n}`, entity_id: null, href: null },
    payload: {},
    created_at: '2026-11-27T12:00:00.000Z',
  };
}

const realFetch = globalThis.fetch;
const realFocus = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus')!;
const focusCalls: Array<{ testId: string | null, options: FocusOptions | undefined }> = [];
const fetched: string[] = [];
let nextPage: ActivityPage = { items: [], next_cursor: null };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  focusCalls.length = 0;
  pushed.length = 0;
  fetched.length = 0;
  nextPage = { items: [], next_cursor: null };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return Response.json(nextPage);
  }) as unknown as typeof fetch;
  Object.defineProperty(HTMLElement.prototype, 'focus', {
    ...realFocus,
    value(this: HTMLElement, options?: FocusOptions) {
      focusCalls.push({ testId: this.getAttribute('data-testid'), options });
      (realFocus.value as (this: HTMLElement, options?: FocusOptions) => void).call(this, options);
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
  Object.defineProperty(HTMLElement.prototype, 'focus', realFocus);
});

const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function loadOlder() {
  await act(async () => {
    byTestId('activity-load-older')!.click();
  });
}

describe('BK-2589 ActivityView load older keeps the reading position', () => {
  it('moves focus to the foot without scrolling when the last page arrives', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1), item(2)], next_cursor: 'cursor-1' } })));
    nextPage = { items: [item(3)], next_cursor: null };

    await loadOlder();

    expect(document.querySelectorAll('[data-testid="activity-rows"] tr').length).toBe(3);
    expect(byTestId('activity-load-older')).toBeNull();
    expect(document.activeElement).toBe(byTestId('activity-foot'));
    expect(focusCalls).toEqual([{ testId: 'activity-foot', options: { preventScroll: true } }]);
  });

  it('does not move focus while older pages remain', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: 'cursor-1' } })));
    nextPage = { items: [item(2)], next_cursor: 'cursor-2' };

    await loadOlder();

    expect(document.querySelectorAll('[data-testid="activity-rows"] tr').length).toBe(2);
    expect(byTestId('activity-load-older')).not.toBeNull();
    expect(focusCalls).toEqual([]);
  });
});

const kindControl = () => byTestId('activity-kind-filter') as HTMLSelectElement;
const optionLabels = () => [...kindControl().options].map(option => option.textContent);

async function chooseKind(value: string) {
  await act(async () => {
    kindControl().value = value;
    kindControl().dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('BK-3101 ActivityView narrows the feed by kind', () => {
  it('starts on All activity and offers every kind but Billing to a Member', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null } })));

    expect(kindControl().value).toBe('');
    expect(optionLabels()).toEqual([
      'All activity',
      'Modules',
      'ATCs',
      'Tests',
      'Runs',
      'Bugs',
      'Milestones',
      'Test Plans',
      'Members',
      'Workspace',
    ]);
  });

  it('offers Billing to the Owner', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, canSeeBilling: true })));

    expect(optionLabels()).toContain('Billing');
  });

  it('reads the kind it was given', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, kind: 'runs' })));

    expect(kindControl().value).toBe('runs');
  });

  it('writes the chosen kind into the address and keeps the control on it', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null } })));

    await chooseKind('bugs');

    expect(pushed).toEqual(['/activity?kind=bugs']);
    expect(kindControl().value).toBe('bugs');
  });

  it('removes the kind from the address when All activity is chosen', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, kind: 'bugs' })));

    await chooseKind('');

    expect(pushed).toEqual(['/activity']);
  });

  it('keeps the kind when loading older entries', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: 'cursor-1' }, kind: 'bugs' })));

    await loadOlder();

    expect(fetched).toHaveLength(1);
    const params = new URL(fetched[0], 'http://localhost').searchParams;
    expect(params.get('kind')).toBe('bugs');
    expect(params.get('cursor')).toBe('cursor-1');
  });

  it('sends no kind while the full feed is shown', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: 'cursor-1' } })));

    await loadOlder();

    expect(new URL(fetched[0], 'http://localhost').searchParams.has('kind')).toBe(false);
  });

  it('says a kind is empty and offers the way back to the full feed', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [], next_cursor: null }, kind: 'milestones' })));

    expect(byTestId('activity-empty')?.textContent).toContain('No activity of this kind yet');
    expect(kindControl().value).toBe('milestones');

    await act(async () => { byTestId('activity-show-all')!.click(); });

    expect(pushed).toEqual(['/activity']);
  });

  it('keeps the full-feed empty copy when no kind is chosen', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [], next_cursor: null } })));

    expect(byTestId('activity-empty')?.textContent).toContain('No activity yet');
    expect(byTestId('activity-show-all')).toBeNull();
  });

  it('keeps the control on the kind and retries within it when the load fails', async () => {
    act(() => root.render(createElement(ActivityView, {
      initialPage: { items: [], next_cursor: null },
      initialError: 'Could not load the activity feed.',
      kind: 'tests',
    })));

    expect(byTestId('activity-error')).not.toBeNull();
    expect(kindControl().value).toBe('tests');

    nextPage = { items: [item(1)], next_cursor: null };
    await act(async () => { byTestId('activity-retry')!.click(); });

    expect(new URL(fetched[0], 'http://localhost').searchParams.get('kind')).toBe('tests');
    expect(document.querySelectorAll('[data-testid="activity-rows"] tr').length).toBe(1);
    expect(kindControl().value).toBe('tests');
  });
});

const ANA = { user_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', email: 'ana@kata.test' };
const LEO = { user_id: '6ba7b810-9dad-41d1-80b4-00c04fd430c8', email: 'leo@kata.test' };
const ME = { user_id: '9b2f1c52-7a3e-4d8b-a1f0-5c6e7d8f9a0b', email: 'me@kata.test' };
const ROSTER = [ME, LEO, ANA];

const personControl = () => byTestId('activity-person-filter') as HTMLSelectElement;

async function choosePerson(value: string) {
  await act(async () => {
    personControl().value = value;
    personControl().dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('BK-3217 ActivityView narrows the feed to one teammate', () => {
  it('starts on Everyone and offers every member sorted A to Z by email', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER })));

    expect(personControl().value).toBe('');
    expect([...personControl().options].map(option => option.textContent)).toEqual([
      'Everyone',
      'ana@kata.test',
      'leo@kata.test',
      'me@kata.test',
    ]);
    expect(personControl().labels?.[0]?.textContent).toBe('Person');
  });

  it('writes the chosen person into the address and keeps the control on them', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER })));

    await choosePerson(LEO.user_id);

    expect(pushed).toEqual([`/activity?person=${LEO.user_id}`]);
    expect(personControl().value).toBe(LEO.user_id);
  });

  it('keeps the kind in the address when the person changes, and the person when the kind changes', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER, kind: 'bugs' })));

    await choosePerson(ANA.user_id);
    expect(pushed.at(-1)).toBe(`/activity?kind=bugs&person=${ANA.user_id}`);

    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER, kind: 'bugs', person: ANA.user_id })));
    await chooseKind('runs');
    expect(pushed.at(-1)).toBe(`/activity?kind=runs&person=${ANA.user_id}`);
  });

  it('keeps the person just chosen when the kind changes before the page catches up', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER })));

    await choosePerson(ANA.user_id);
    await chooseKind('runs');

    expect(pushed.at(-1)).toBe(`/activity?kind=runs&person=${ANA.user_id}`);
  });

  it('removes only the person from the address when Everyone is chosen', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null }, members: ROSTER, kind: 'bugs', person: ANA.user_id })));

    expect(personControl().value).toBe(ANA.user_id);
    await choosePerson('');

    expect(pushed).toEqual(['/activity?kind=bugs']);
  });

  it('keeps the person and the kind when loading older entries', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: 'cursor-1' }, members: ROSTER, kind: 'bugs', person: ANA.user_id })));
    nextPage = { items: [item(2)], next_cursor: null };

    await loadOlder();

    const params = new URL(fetched[0], 'http://localhost').searchParams;
    expect(params.get('person')).toBe(ANA.user_id);
    expect(params.get('kind')).toBe('bugs');
    expect(params.get('cursor')).toBe('cursor-1');
  });

  it('sends no person while everyone is shown', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: 'cursor-1' }, members: ROSTER })));
    nextPage = { items: [item(2)], next_cursor: null };

    await loadOlder();

    expect(new URL(fetched[0], 'http://localhost').searchParams.has('person')).toBe(false);
  });

  it('says a person has nothing and offers the way back to everyone, keeping the kind', async () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [], next_cursor: null }, members: ROSTER, kind: 'milestones', person: LEO.user_id })));

    expect(byTestId('activity-empty')?.textContent).toContain('No activity by this person yet');
    expect(byTestId('activity-show-all')).toBeNull();
    expect(personControl().value).toBe(LEO.user_id);

    await act(async () => { byTestId('activity-show-everyone')!.click(); });

    expect(pushed).toEqual(['/activity?kind=milestones']);
  });

  it('keeps the other empty copies when no person is chosen', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [], next_cursor: null }, members: ROSTER, kind: 'milestones' })));

    expect(byTestId('activity-empty')?.textContent).toContain('No activity of this kind yet');
    expect(byTestId('activity-show-everyone')).toBeNull();
  });

  it('keeps the control on the person and retries within it when the load fails', async () => {
    act(() => root.render(createElement(ActivityView, {
      initialPage: { items: [], next_cursor: null },
      initialError: 'Could not load the activity feed.',
      members: ROSTER,
      person: ANA.user_id,
    })));

    expect(byTestId('activity-error')).not.toBeNull();
    expect(personControl().value).toBe(ANA.user_id);

    nextPage = { items: [item(1)], next_cursor: null };
    await act(async () => { byTestId('activity-retry')!.click(); });

    const params = new URL(fetched[0], 'http://localhost').searchParams;
    expect(params.get('person')).toBe(ANA.user_id);
    expect(params.has('cursor')).toBe(false);
    expect(document.querySelectorAll('[data-testid="activity-rows"] tr').length).toBe(1);
    expect(personControl().value).toBe(ANA.user_id);
  });

  it('offers only Everyone when the roster could not be read', () => {
    act(() => root.render(createElement(ActivityView, { initialPage: { items: [item(1)], next_cursor: null } })));

    expect([...personControl().options].map(option => option.textContent)).toEqual(['Everyone']);
  });
});

function entry(id: string, entityType: string, action: string, label: string, href: string | null, payload: Record<string, unknown> = {}): ActivityItem {
  return {
    id,
    entity_type: entityType,
    action,
    action_label: action,
    actor: { user_id: null, email: null },
    item: { label, entity_id: 'aa000000-0000-4000-8000-000000000001', href },
    payload,
    created_at: '2026-12-18T10:00:00.000Z',
  };
}

const itemLink = (id: string) => byTestId(`activity-item-link-${id}`) as HTMLAnchorElement | null;

function renderEntries(items: ActivityItem[]) {
  act(() => root.render(createElement(ActivityView, { initialPage: { items, next_cursor: null } })));
}

describe('BK-3218 ActivityView opens the item an entry is about', () => {
  it('links the item name of each kind that has a page to its address', () => {
    renderEntries([
      entry('e-atc', 'atc', 'atc.created', 'Pay with a saved card', '/projects/checkout/atcs/a1'),
      entry('e-test', 'test', 'test.renamed', 'Checkout works', '/projects/checkout/tests/t1'),
      entry('e-run', 'run', 'run.finished', 'a run', '/projects/checkout/runs/r1'),
      entry('e-bug', 'bug', 'bug.status_changed', 'a bug', '/projects/checkout/bugs/b1'),
      entry('e-ms', 'milestone', 'milestone.archived', 'Release 2', '/projects/checkout/milestones/m1'),
      entry('e-plan', 'test_plan', 'test_plan.archived', 'Sprint 12', '/projects/checkout/plans/p1'),
    ]);

    expect(itemLink('e-atc')?.getAttribute('href')).toBe('/projects/checkout/atcs/a1');
    expect(itemLink('e-atc')?.textContent).toBe('Pay with a saved card');
    expect(itemLink('e-test')?.getAttribute('href')).toBe('/projects/checkout/tests/t1');
    expect(itemLink('e-run')?.getAttribute('href')).toBe('/projects/checkout/runs/r1');
    expect(itemLink('e-bug')?.getAttribute('href')).toBe('/projects/checkout/bugs/b1');
    expect(itemLink('e-bug')?.textContent).toBe('a bug');
    expect(itemLink('e-ms')?.getAttribute('href')).toBe('/projects/checkout/milestones/m1');
    expect(itemLink('e-plan')?.getAttribute('href')).toBe('/projects/checkout/plans/p1');
  });

  it('opens by keyboard because the name is a real anchor, in the same tab', () => {
    renderEntries([entry('e-atc', 'atc', 'atc.created', 'Pay with a saved card', '/projects/checkout/atcs/a1')]);

    const link = itemLink('e-atc')!;
    expect(link.tagName).toBe('A');
    expect(link.tabIndex).not.toBe(-1);
    expect(link.getAttribute('target')).toBeNull();
  });

  it('keeps the name as plain text with a note when the item of a kind with a page is gone', () => {
    renderEntries([entry('e-bug', 'bug', 'bug.status_changed', 'a bug', null)]);

    expect(itemLink('e-bug')).toBeNull();
    expect(byTestId('activity-row-e-bug')?.querySelector('a')).toBeNull();
    expect(byTestId('activity-row-e-bug')?.textContent).toContain('a bug');
    expect(byTestId('activity-item-unavailable-e-bug')?.textContent).toBe('(no longer available)');
  });

  it('shows plain text and no note for entries without a page of their own', () => {
    renderEntries([
      entry('e-mod', 'module', 'module.renamed', 'Payments', null),
      entry('e-mem', 'workspace_member', 'member.role_changed', 'leo@example.com', null),
      entry('e-exp', 'workspace', 'export.requested', 'a workspace', null),
    ]);

    for (const id of ['e-mod', 'e-mem', 'e-exp']) {
      expect(itemLink(id)).toBeNull();
      expect(byTestId(`activity-item-unavailable-${id}`)).toBeNull();
      expect(byTestId(`activity-row-${id}`)?.querySelector('a')).toBeNull();
    }
  });

  it('keeps the affected Tests of an ATC update as plain text', () => {
    renderEntries([
      entry('e-upd', 'atc', 'atc.updated', 'Pay with a saved card', '/projects/checkout/atcs/a1', {
        affected_test_count: 1,
        affected_tests: [{ title: 'Checkout works' }],
      }),
    ]);

    const affected = byTestId('activity-affected-e-upd')!;
    expect(affected.textContent).toBe('Checkout works');
    expect(affected.querySelector('a')).toBeNull();
    expect(byTestId('activity-row-e-upd')?.querySelectorAll('a').length).toBe(1);
  });
});

describe('BK-3317 ActivityView shows a User Story restore', () => {
  it('says what came back with the story, as plain text without a note', () => {
    renderEntries([
      entry('e-back', 'user_story', 'user_story.restored', 'Pay by card', null, { title: 'Pay by card', acceptance_criteria: 2, atcs: 2 }),
      entry('e-alone', 'user_story', 'user_story.restored', 'Pay by cash', null, { title: 'Pay by cash', acceptance_criteria: 0, atcs: 0 }),
    ]);

    expect(byTestId('activity-row-e-back')?.textContent).toContain('Pay by card');
    expect(byTestId('activity-restored-e-back')?.textContent).toBe('Back with 2 acceptance criteria and 2 ATCs');
    expect(byTestId('activity-restored-e-alone')?.textContent).toBe('Nothing else came back with it');
    expect(byTestId('activity-item-unavailable-e-back')).toBeNull();
  });
});

describe('BK-3318 ActivityView shows a Module duplicate', () => {
  it('names the new Module, and the source and counts on the second line', () => {
    renderEntries([
      entry('e-dup', 'module', 'module.duplicated', 'Checkout (copy)', null, { name: 'Checkout (copy)', source_name: 'Checkout', modules: 2, user_stories: 1, acceptance_criteria: 2, atcs: 2, atcs_skipped: 1 }),
    ]);

    expect(byTestId('activity-row-e-dup')?.textContent).toContain('Checkout (copy)');
    expect(byTestId('activity-duplicated-e-dup')?.textContent).toBe('From Checkout, with 1 sub-module, 1 user story, 2 acceptance criteria and 2 ATCs. 1 ATC left out');
    expect(byTestId('activity-restored-e-dup')).toBeNull();
  });
});

describe('BK-3349 ActivityView shows a User Story move', () => {
  it('names the story, and the old and new Module on the second line', () => {
    renderEntries([
      entry('e-move', 'user_story', 'user_story.moved', 'Pay by card', null, { title: 'Pay by card', old_module: 'Cart', new_module: 'Shop / Checkout', atcs_moved: 3, atcs_archived: 1 }),
    ]);

    expect(byTestId('activity-row-e-move')?.textContent).toContain('Pay by card');
    expect(byTestId('activity-moved-e-move')?.textContent).toBe('From Cart to Shop / Checkout, with 3 ATCs');
    expect(byTestId('activity-item-unavailable-e-move')).toBeNull();
  });
});
