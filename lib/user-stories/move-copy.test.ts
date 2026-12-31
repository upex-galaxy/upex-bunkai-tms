import { describe, expect, it } from 'bun:test';
import { formatUserStoryMoved } from './move-copy';

describe('formatUserStoryMoved', () => {
  it('names both Modules and the ATCs that moved', () => {
    expect(formatUserStoryMoved('user_story.moved', { old_module: 'Cart', new_module: 'Shop / Checkout', atcs_moved: 1 }))
      .toBe('From Cart to Shop / Checkout, with 1 ATC');
    expect(formatUserStoryMoved('user_story.moved', { old_module: 'Cart', new_module: 'Checkout', atcs_moved: 0 }))
      .toBe('From Cart to Checkout');
  });

  it('survives an empty payload and ignores other actions', () => {
    expect(formatUserStoryMoved('user_story.moved', {})).toBe('From another module to another module');
    expect(formatUserStoryMoved('user_story.restored', { old_module: 'Cart' })).toBeNull();
  });
});
