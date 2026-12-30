import { describe, expect, it } from 'bun:test';
import { duplicateModuleToast, formatModuleDuplicated } from './duplicate-copy';

const EMPTY = { modules: 1, user_stories: 0, acceptance_criteria: 0, atcs: 0, atcs_skipped: 0 };

describe('duplicateModuleToast', () => {
  it('names the new Module and counts what came with it, zero counts left out', () => {
    expect(duplicateModuleToast({ module: { id: 'm', name: 'Checkout (copy)' }, counts: { modules: 2, user_stories: 1, acceptance_criteria: 2, atcs: 2, atcs_skipped: 0 } }))
      .toBe('Created "Checkout (copy)" with 1 sub-module, 1 user story, 2 acceptance criteria and 2 ATCs.');
    expect(duplicateModuleToast({ module: { id: 'm', name: 'Empty (copy)' }, counts: EMPTY })).toBe('Created "Empty (copy)".');
  });

  it('says how many ATCs were left out', () => {
    const created = { id: 'm', name: 'A (copy)' };
    expect(duplicateModuleToast({ module: created, counts: { ...EMPTY, atcs_skipped: 1 } }))
      .toBe('Created "A (copy)". 1 ATC was left out because it could not keep its user story.');
    expect(duplicateModuleToast({ module: created, counts: { ...EMPTY, atcs: 1, atcs_skipped: 3 } }))
      .toBe('Created "A (copy)" with 1 ATC. 3 ATCs were left out because they could not keep their user story.');
  });
});

describe('formatModuleDuplicated', () => {
  it('names the source and the counts, for module.duplicated only', () => {
    expect(formatModuleDuplicated('module.duplicated', { source_name: 'Checkout', modules: 1, atcs: 2, atcs_skipped: 2 }))
      .toBe('From Checkout, with 2 ATCs. 2 ATCs left out');
    expect(formatModuleDuplicated('module.duplicated', { source_name: 'Checkout', modules: 1 })).toBe('From Checkout');
    expect(formatModuleDuplicated('module.restored', { modules: 2 })).toBeNull();
  });

  it('reads a payload with missing fields without breaking', () => {
    expect(formatModuleDuplicated('module.duplicated', {})).toBe('From another module');
  });
});
