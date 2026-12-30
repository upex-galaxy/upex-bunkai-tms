import { describe, expect, it } from 'bun:test';
import { strandedAtcError } from './move-errors';

function atc(title: string, archived = false) {
  return { id: `id-${title}`, slug: `child/${title}`, title, archived, user_story_id: 's1', user_story_title: 'Pay by card' };
}

function raised(atcs: unknown[], count = atcs.length) {
  return { code: '45003', message: 'atc_outside_user_story_branch', details: JSON.stringify({ atc_count: count, atcs }) };
}

describe('strandedAtcError', () => {
  it('names the one blocking ATC in a 422', () => {
    const error = strandedAtcError(raised([atc('Rejects an expired card')]));
    expect(error?.status).toBe(422);
    expect(error?.code).toBe('validation_failed');
    expect(error?.details).toEqual({ reason: 'atc_outside_user_story_branch', atc_count: 1, atcs: [atc('Rejects an expired card')] });
    expect(error?.message).toBe('This move would leave 1 ATC outside its User Story\'s module branch: "Rejects an expired card". Move it to its User Story\'s module and retry.');
  });

  it('names three and counts the rest from the full total, not from the list', () => {
    const error = strandedAtcError(raised(['A', 'B', 'C', 'D'].map(title => atc(title)), 61));
    expect(error?.message).toBe('This move would leave 61 ATCs outside their User Story\'s module branch: "A", "B", "C" and 58 more. Move them to their User Story\'s module and retry.');
    expect(error?.details).toMatchObject({ atc_count: 61 });
  });

  it('marks an archived ATC and says to restore it first', () => {
    const error = strandedAtcError(raised([atc('A'), atc('B', true)]));
    expect(error?.message).toBe('This move would leave 2 ATCs outside their User Story\'s module branch: "A", "B" (archived). Restore the archived ones first, with their User Story or Module if that is archived too. Then move them all to their User Story\'s module and retry.');
  });

  it('gives the same way out when the only blocker is archived', () => {
    const error = strandedAtcError(raised([atc('A', true)]));
    expect(error?.message).toBe('This move would leave 1 ATC outside its User Story\'s module branch: "A" (archived). Restore it first, with its User Story or Module if that is archived too. Then move it to its User Story\'s module and retry.');
  });

  it('still answers the named refusal when the detail is unreadable', () => {
    const error = strandedAtcError({ code: '45003', message: 'atc_outside_user_story_branch', details: 'not json' });
    expect(error?.status).toBe(422);
    expect(error?.details).toEqual({ reason: 'atc_outside_user_story_branch', atc_count: null, atcs: [] });
    expect(error?.message).toBe('This move would leave ATCs outside their User Story\'s module branch. Move them to their User Story\'s module and retry.');
  });

  it('leaves the invalid parent that shares the SQLSTATE alone', () => {
    expect(strandedAtcError({ code: '45003', message: 'parent_invalid' })).toBeNull();
  });
});
