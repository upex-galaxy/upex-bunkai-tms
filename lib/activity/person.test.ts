import { describe, expect, it } from 'bun:test';
import { buildActivityHref, resolveActivityPerson, sortActivityMembers } from './person';

const ANA = { user_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', email: 'ana@kata.test' };
const LEO = { user_id: '6ba7b810-9dad-41d1-80b4-00c04fd430c8', email: 'leo@kata.test' };
const ME = { user_id: '9b2f1c52-7a3e-4d8b-a1f0-5c6e7d8f9a0b', email: 'Maria@kata.test' };
const MEMBERS = [ANA, LEO, ME];

describe('sortActivityMembers', () => {
  it('sorts A to Z by email ignoring case, the reader in their sorted place', () => {
    const sorted = sortActivityMembers([ME, LEO, ANA]);
    expect(sorted.map(m => m.email)).toEqual(['ana@kata.test', 'leo@kata.test', 'Maria@kata.test']);
  });

  it('does not mutate the roster it was given', () => {
    const roster = [ME, ANA];
    sortActivityMembers(roster);
    expect(roster).toEqual([ME, ANA]);
  });

  it('breaks a tie by id so the order is stable', () => {
    const a = { user_id: '00000000-0000-4000-8000-000000000002', email: 'same@kata.test' };
    const b = { user_id: '00000000-0000-4000-8000-000000000001', email: 'SAME@kata.test' };
    expect(sortActivityMembers([a, b]).map(m => m.user_id)).toEqual([b.user_id, a.user_id]);
  });
});

describe('resolveActivityPerson', () => {
  it('keeps the id of a current member', () => {
    expect(resolveActivityPerson(ANA.user_id, MEMBERS)).toBe(ANA.user_id);
  });

  it('reads an id in capitals as the same member', () => {
    expect(resolveActivityPerson(ANA.user_id.toUpperCase(), MEMBERS)).toBe(ANA.user_id);
  });

  it('falls back to everyone for a value that is not a member identifier', () => {
    for (const raw of ['', ' ', 'leo@kata.test', 'not-an-id', ` ${ANA.user_id}`, `${ANA.user_id} `, `${ANA.user_id}'--`]) {
      expect(resolveActivityPerson(raw, MEMBERS)).toBeNull();
    }
  });

  it('falls back to everyone for a former member or a stranger', () => {
    expect(resolveActivityPerson('11111111-2222-4333-8444-555555555555', MEMBERS)).toBeNull();
  });

  it('falls back to everyone when the person is repeated or missing', () => {
    expect(resolveActivityPerson([ANA.user_id, ANA.user_id], MEMBERS)).toBeNull();
    expect(resolveActivityPerson([ANA.user_id, LEO.user_id], MEMBERS)).toBeNull();
    expect(resolveActivityPerson(undefined, MEMBERS)).toBeNull();
  });

  it('falls back to everyone when there is no roster', () => {
    expect(resolveActivityPerson(ANA.user_id, [])).toBeNull();
  });
});

describe('buildActivityHref', () => {
  it('writes the kind and the person together, and omits what is not chosen', () => {
    expect(buildActivityHref({ kind: null, person: null })).toBe('/activity');
    expect(buildActivityHref({ kind: 'bugs', person: null })).toBe('/activity?kind=bugs');
    expect(buildActivityHref({ kind: null, person: ANA.user_id })).toBe(`/activity?person=${ANA.user_id}`);
    expect(buildActivityHref({ kind: 'bugs', person: ANA.user_id })).toBe(`/activity?kind=bugs&person=${ANA.user_id}`);
  });
});
