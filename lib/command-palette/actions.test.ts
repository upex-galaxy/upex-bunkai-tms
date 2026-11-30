import { describe, expect, test } from 'bun:test';
import { createActions, matchesActionQuery, moduleBugsActions } from './actions';

// BK-2548 — the command palette's Actions group: create actions narrowed by
// the typed words (AI Product Owner ruling 1) and one Show Bugs entry per
// Module the search returned.

const MEMBER = { slug: 'storefront', canCreate: true };
const PAYMENTS = '3f2b8c1e-9d4a-4b7e-8a61-2c5d9e0f7a13';
const BACK_OFFICE_PAYMENTS = '7a1c5e90-2b3d-4f68-9c0e-1d2e3f4a5b6c';

function labels(query: string): string[] {
  return createActions(MEMBER, query).map(action => action.label);
}

describe('createActions narrowing', () => {
  test('an empty query offers Create ATC then Create Test', () => {
    expect(labels('')).toEqual(['Create ATC', 'Create Test']);
  });

  test('whitespace-only input behaves like empty', () => {
    expect(labels('   ')).toEqual(['Create ATC', 'Create Test']);
  });

  test.each([
    ['c', ['Create ATC', 'Create Test']],
    ['create atc', ['Create ATC']],
    ['CREATE test', ['Create Test']],
    ['zzzz', []],
    ['cre at', ['Create ATC']],
    ['atc create', ['Create ATC']],
    ['at', ['Create ATC']],
    ['  create   atc  ', ['Create ATC']],
    ['créate atc', ['Create ATC']],
    ['te', ['Create Test']],
    ['create atc x', []],
  ])('%p offers %p', (query, expected) => {
    expect(labels(query)).toEqual(expected);
  });

  test('every typed word must start a word of the name, not sit inside one', () => {
    expect(matchesActionQuery('reate', 'Create ATC')).toBe(false);
  });

  test('the create actions open the forms of the current Project', () => {
    expect(createActions(MEMBER, '').map(action => action.href)).toEqual([
      '/projects/storefront/atcs/new',
      '/projects/storefront/tests/new',
    ]);
  });

  test('a Viewer or a read-only Project gets no create action', () => {
    expect(createActions({ slug: 'storefront', canCreate: false }, '')).toEqual([]);
  });

  test('outside a Project there is no create action', () => {
    expect(createActions(null, 'create')).toEqual([]);
  });
});

describe('moduleBugsActions', () => {
  test('one Show Bugs entry per Module, naming its Project and opening its Bug Reports filtered by Module', () => {
    const actions = moduleBugsActions([
      { id: PAYMENTS, name: 'Payments', project_slug: 'storefront', project_name: 'Storefront' },
      { id: BACK_OFFICE_PAYMENTS, name: 'Payments', project_slug: 'back-office', project_name: 'Back office' },
    ]);
    expect(actions).toEqual([
      { id: `bugs-${PAYMENTS}`, kind: 'module-bugs', label: 'Show Bugs in Payments', href: `/projects/storefront/bugs?module=${PAYMENTS}`, projectName: 'Storefront' },
      { id: `bugs-${BACK_OFFICE_PAYMENTS}`, kind: 'module-bugs', label: 'Show Bugs in Payments', href: `/projects/back-office/bugs?module=${BACK_OFFICE_PAYMENTS}`, projectName: 'Back office' },
    ]);
  });

  test('no Module results, no Show Bugs entry', () => {
    expect(moduleBugsActions([])).toEqual([]);
  });
});
