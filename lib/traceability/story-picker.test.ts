import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
import { describe, expect, test } from 'bun:test';
import {
  modulesWithDirectStories,
  resolveStoryScope,
  storyOptionLabel,
  storyPickerGroups,
  traceabilityHref,
  visibleStoryGroups,
} from './story-picker';

const AT = '2026-11-01T10:00:00+00:00';

function story(id: string, moduleId: string, title: string, extra: Partial<UserStoryWithChildren> = {}): UserStoryWithChildren {
  return {
    id,
    module_id: moduleId,
    project_id: 'p',
    title,
    description: null,
    external_id: null,
    external_url: null,
    status: 'draft',
    created_at: AT,
    archived_at: null,
    acceptance_criteria: [],
    atcs: [],
    ...extra,
  };
}

function mod(id: string, name: string, extra: Partial<ModuleTreeNode> = {}): ModuleTreeNode {
  return {
    id,
    project_id: 'p',
    parent_module_id: null,
    path: id,
    name,
    position: 0,
    description: null,
    created_at: AT,
    archived_at: null,
    children: [],
    user_stories: [],
    atcs: [],
    ...extra,
  };
}

function storefront(): ModuleTreeNode[] {
  const coupons = mod('coupons', 'Coupons', {
    parent_module_id: 'checkout',
    user_stories: [story('us140', 'coupons', 'Stack coupons', { external_id: 'US-140' })],
  });
  return [
    mod('checkout', 'Checkout', {
      children: [coupons],
      user_stories: [
        story('us118', 'checkout', 'Cart totals', { external_id: 'US-118', created_at: '2026-11-02T10:00:00+00:00' }),
        story('us104', 'checkout', 'Password reset', { external_id: 'US-104' }),
        story('us090', 'checkout', 'Guest checkout', { external_id: 'US-090', archived_at: AT }),
      ],
    }),
    mod('search', 'Search', {
      user_stories: [story('us127', 'search', 'Weekly digests', { external_id: 'US-127' })],
    }),
    mod('payments', 'Payments', {
      children: [mod('cards', 'Cards', { parent_module_id: 'payments', user_stories: [story('saved', 'cards', 'Saved cards')] })],
    }),
    mod('legacy', 'Legacy', { archived_at: AT, user_stories: [story('old', 'legacy', 'Old story')] }),
  ];
}

describe('storyOptionLabel', () => {
  test('puts the identifier before the title', () => {
    expect(storyOptionLabel({ external_id: 'US-104', title: 'Password reset' })).toBe('US-104 Password reset');
  });

  test('falls back to the title when the Story has no identifier', () => {
    expect(storyOptionLabel({ external_id: null, title: 'Saved cards' })).toBe('Saved cards');
    expect(storyOptionLabel({ external_id: '  ', title: 'Saved cards' })).toBe('Saved cards');
  });
});

describe('storyPickerGroups', () => {
  test('lists live Stories grouped by Module path in explorer order, creation order inside a Module', () => {
    expect(storyPickerGroups(storefront())).toEqual([
      { moduleId: 'checkout', label: 'Checkout', stories: [{ id: 'us104', label: 'US-104 Password reset' }, { id: 'us118', label: 'US-118 Cart totals' }] },
      { moduleId: 'coupons', label: 'Checkout / Coupons', stories: [{ id: 'us140', label: 'US-140 Stack coupons' }] },
      { moduleId: 'search', label: 'Search', stories: [{ id: 'us127', label: 'US-127 Weekly digests' }] },
      { moduleId: 'cards', label: 'Payments / Cards', stories: [{ id: 'saved', label: 'Saved cards' }] },
    ]);
  });

  test('leaves out archived Stories, archived Modules and every Module under them', () => {
    const tree = [mod('gone', 'Gone', {
      archived_at: AT,
      children: [mod('child', 'Child', { parent_module_id: 'gone', user_stories: [story('s', 'child', 'Under an archived parent')] })],
    })];
    expect(storyPickerGroups(tree)).toEqual([]);
  });

  test('returns no group for a Project without live Stories', () => {
    expect(storyPickerGroups([mod('empty', 'Empty')])).toEqual([]);
    expect(storyPickerGroups([])).toEqual([]);
  });

  test('lists every Story of a Module with more than a thousand of them', () => {
    const many = Array.from({ length: 1001 }, (_, i) => story(`s${String(i).padStart(4, '0')}`, 'big', `Story ${i}`));
    const [group] = storyPickerGroups([mod('big', 'Big', { user_stories: many })]);
    expect(group.stories).toHaveLength(1001);
    expect(group.stories.at(-1)!.id).toBe('s1000');
  });
});

describe('resolveStoryScope and visibleStoryGroups', () => {
  const groups = storyPickerGroups(storefront());

  test('a Module with direct Stories narrows the list to its own Stories', () => {
    expect(resolveStoryScope(groups, 'checkout')).toBe('checkout');
    expect(visibleStoryGroups(groups, 'checkout').flatMap(g => g.stories.map(s => s.id))).toEqual(['us104', 'us118']);
    expect(visibleStoryGroups(groups, 'coupons').flatMap(g => g.stories.map(s => s.id))).toEqual(['us140']);
  });

  test('an unknown, archived, empty or foreign scope is ignored and every live Story is listed', () => {
    for (const scope of ['payments', 'legacy', 'other-project-module', 'not-a-uuid', '', null]) {
      expect(resolveStoryScope(groups, scope)).toBeNull();
      expect(visibleStoryGroups(groups, scope)).toEqual(groups);
    }
  });
});

describe('modulesWithDirectStories', () => {
  test('holds only Modules with a live Story directly inside', () => {
    expect([...modulesWithDirectStories(storefront())].sort()).toEqual(['cards', 'checkout', 'coupons', 'search']);
  });
});

describe('traceabilityHref', () => {
  test('writes only the Story and the scope', () => {
    expect(traceabilityHref('storefront')).toBe('/projects/storefront/traceability');
    expect(traceabilityHref('storefront', { story: 'us118' })).toBe('/projects/storefront/traceability?story=us118');
    expect(traceabilityHref('storefront', { scope: 'checkout' })).toBe('/projects/storefront/traceability?scope=checkout');
    expect(traceabilityHref('storefront', { story: 'us118', scope: 'checkout' })).toBe('/projects/storefront/traceability?story=us118&scope=checkout');
    expect(traceabilityHref('storefront', { story: null, scope: null })).toBe('/projects/storefront/traceability');
  });
});
