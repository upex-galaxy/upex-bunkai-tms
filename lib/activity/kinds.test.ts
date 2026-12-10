import { ACTIVITY_ALLOWED_ACTIONS, BILLING_ACTIVITY_ACTIONS } from '@lib/activity/constants';
import {
  ACTIVITY_KIND_ACTIONS,
  ACTIVITY_KIND_LABELS,
  ACTIVITY_KINDS,
  isActivityKind,
  resolveActivityKind,
  visibleActivityKinds,
} from '@lib/activity/kinds';
import { describe, expect, test } from 'bun:test';

describe('activity kind table', () => {
  test('every allowed action belongs to exactly one kind', () => {
    for (const action of ACTIVITY_ALLOWED_ACTIONS) {
      const owners = ACTIVITY_KINDS.filter(kind => (ACTIVITY_KIND_ACTIONS[kind] as readonly string[]).includes(action));
      expect({ action, owners: owners.length }).toEqual({ action, owners: 1 });
    }
  });

  test('no kind lists an action the feed does not allow', () => {
    const allowed = new Set<string>(ACTIVITY_ALLOWED_ACTIONS);
    for (const kind of ACTIVITY_KINDS) {
      for (const action of ACTIVITY_KIND_ACTIONS[kind]) {
        expect({ kind, action, allowed: allowed.has(action) }).toEqual({ kind, action, allowed: true });
      }
    }
  });

  test('the kinds together cover the whole allowlist, no more and no less', () => {
    const covered = ACTIVITY_KINDS.flatMap(kind => ACTIVITY_KIND_ACTIONS[kind]);
    expect(covered.length).toBe(ACTIVITY_ALLOWED_ACTIONS.length);
    expect(new Set(covered)).toEqual(new Set(ACTIVITY_ALLOWED_ACTIONS));
  });

  test('billing is exactly the billing allowlist', () => {
    expect(ACTIVITY_KIND_ACTIONS.billing).toEqual(BILLING_ACTIVITY_ACTIONS);
  });

  test('every kind has a label', () => {
    for (const kind of ACTIVITY_KINDS) {
      expect(ACTIVITY_KIND_LABELS[kind].length).toBeGreaterThan(0);
    }
  });
});

describe('visibleActivityKinds', () => {
  test('the Owner is offered Billing', () => {
    expect(visibleActivityKinds(true)).toContain('billing');
  });

  test('anyone else is not', () => {
    expect(visibleActivityKinds(false)).not.toContain('billing');
    expect(visibleActivityKinds(false).length).toBe(ACTIVITY_KINDS.length - 1);
  });
});

describe('isActivityKind', () => {
  test('accepts every kind and nothing else', () => {
    for (const kind of ACTIVITY_KINDS) {
      expect(isActivityKind(kind)).toBe(true);
    }
    expect(isActivityKind('RUNS')).toBe(false);
    expect(isActivityKind('')).toBe(false);
    expect(isActivityKind(['runs'])).toBe(false);
    expect(isActivityKind(null)).toBe(false);
  });
});

describe('resolveActivityKind', () => {
  test('a valid kind resolves for everyone', () => {
    expect(resolveActivityKind('bugs', false)).toBe('bugs');
    expect(resolveActivityKind('bugs', true)).toBe('bugs');
  });

  test('billing resolves for the Owner only', () => {
    expect(resolveActivityKind('billing', true)).toBe('billing');
    expect(resolveActivityKind('billing', false)).toBeNull();
  });

  test('an absent, unknown, mixed-case or repeated value resolves to the full feed', () => {
    expect(resolveActivityKind(undefined, true)).toBeNull();
    expect(resolveActivityKind(null, true)).toBeNull();
    expect(resolveActivityKind('nope', true)).toBeNull();
    expect(resolveActivityKind('Runs', true)).toBeNull();
    expect(resolveActivityKind(['runs', 'bugs'], true)).toBeNull();
  });
});
