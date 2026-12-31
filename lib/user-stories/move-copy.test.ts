import { describe, expect, it } from 'bun:test';
import { formatUserStoryMoved, moveCountSentence, userStoryMovedToast } from './move-copy';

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

describe('the words of the move dialog', () => {
  it('says how many ATCs will change Module, zero included, and names the archived ones', () => {
    expect(moveCountSentence({ changed: true, atcs_moved: 0, atcs_archived: 0 })).toBe('0 ATCs will change module.');
    expect(moveCountSentence({ changed: true, atcs_moved: 1, atcs_archived: 0 })).toBe('1 ATC will change module.');
    expect(moveCountSentence({ changed: true, atcs_moved: 3, atcs_archived: 1 })).toBe('3 ATCs will change module, 1 of them archived.');
  });

  it('names the story, the destination and the ATCs in the toast', () => {
    expect(userStoryMovedToast('Pay by card', 'Shop / Checkout', { changed: true, atcs_moved: 3, atcs_archived: 1 }))
      .toBe('Moved "Pay by card" to Shop / Checkout. 3 ATCs changed module.');
    expect(userStoryMovedToast('Pay by card', 'Checkout', { changed: false, atcs_moved: 0, atcs_archived: 0 }))
      .toBe('"Pay by card" was already in Checkout.');
  });
});
