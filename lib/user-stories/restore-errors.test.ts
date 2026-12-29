import { isProjectReadOnlyFailure } from '@lib/api/project-read-only';
import { describe, expect, it } from 'bun:test';
import { storyRestoreErrorFrom } from './restore-errors';

describe('storyRestoreErrorFrom', () => {
  it('names the archived ancestor in a 409', () => {
    const error = storyRestoreErrorFrom({
      code: '45004',
      message: 'ancestor_archived',
      details: JSON.stringify({ ancestor_id: 'a1', ancestor_name: 'Payments' }),
    });
    expect(error.status).toBe(409);
    expect(error.code).toBe('conflict');
    expect(error.details).toEqual({ reason: 'ancestor_archived', ancestor_id: 'a1', ancestor_name: 'Payments' });
    expect(error.message).toBe('Restore "Payments" first. It is still archived.');
  });

  it('still answers the named refusal when the detail is unreadable', () => {
    const error = storyRestoreErrorFrom({ code: '45004', message: 'ancestor_archived', details: 'not json' });
    expect(error.details).toEqual({ reason: 'ancestor_archived', ancestor_id: null, ancestor_name: null });
    expect(error.message).toBe('Restore its archived module first. It is still archived.');
  });

  it('names the taken key and asks to remove the other story, since a key cannot be edited', () => {
    const error = storyRestoreErrorFrom({ code: '45006', message: 'story_key_collision', details: JSON.stringify({ external_id: 'BK-999' }) });
    expect(error.status).toBe(409);
    expect(error.details).toEqual({ reason: 'story_key_collision', external_id: 'BK-999' });
    expect(error.message).toBe('An active user story already uses the key BK-999. Remove that story first, then retry.');
  });

  it('reads a key taken mid-restore from the index, and no other 23505', () => {
    const taken = storyRestoreErrorFrom({
      code: '23505',
      message: 'duplicate key value violates unique constraint "user_stories_project_external_id_uniq"',
    });
    expect(taken.status).toBe(409);
    expect(taken.details).toEqual({ reason: 'story_key_collision', external_id: null });
    expect(taken.message).toBe('An active user story already uses this story\'s key. Remove that story first, then retry.');

    expect(storyRestoreErrorFrom({ code: '23505', message: 'duplicate key value violates unique constraint "x"' }).status).toBe(500);
  });

  it('names a crossed transaction as retryable, not a 500', () => {
    const error = storyRestoreErrorFrom({ code: '40P01', message: 'deadlock detected' });
    expect(error.status).toBe(409);
    expect(error.details).toEqual({ reason: 'concurrent_change' });
  });

  it('maps the role gate and the missing id', () => {
    const forbidden = storyRestoreErrorFrom({ code: '42501', message: 'forbidden' });
    expect(forbidden.status).toBe(403);
    expect(forbidden.details).toEqual({ reason: 'forbidden_role' });
    expect(storyRestoreErrorFrom({ code: 'P0002', message: 'user_story_not_found' }).status).toBe(404);
  });

  it('leaves the read-only project recognisable to the API handler', () => {
    expect(isProjectReadOnlyFailure(storyRestoreErrorFrom({ code: '45701', message: 'project_read_only' }))).toBe(true);
  });

  it('keeps anything else a 500', () => {
    expect(storyRestoreErrorFrom({ code: 'P0001', message: 'test_failpoint' }).status).toBe(500);
  });
});
