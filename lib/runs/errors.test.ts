import { ApiError } from '@lib/api/error-envelope';
import { mapRunRpcError } from '@lib/runs/errors';
import { describe, expect, test } from 'bun:test';

// BK-34 — the start-run / read-run error mapper. The RPC raises the runs-domain
// 452xx block (45200 executor_mode_invalid, 45201 environment_invalid, 45202
// no_executable_steps) plus the standard 42501 (forbidden / non-disclosure on
// create) and P0002 (not_found / non-disclosure on read).

// `mapRunRpcError` always throws; capture the ApiError so each case can assert
// code/status/message/details.
function capture(error: { code?: string, message: string }): ApiError {
  try {
    mapRunRpcError(error);
  }
  catch (err) {
    if (err instanceof ApiError) {
      return err;
    }
    throw err;
  }
}

describe('mapRunRpcError', () => {
  test('42501 → forbidden 403 (non-disclosing — also the missing-Test case)', () => {
    const err = capture({ code: '42501', message: 'forbidden' });
    expect(err.code).toBe('forbidden');
    expect(err.status).toBe(403);
    expect(err.details).toEqual({ reason: 'not_a_member' });
  });

  test('P0002 → not_found 404 (read non-disclosure)', () => {
    const err = capture({ code: 'P0002', message: 'run_not_found' });
    expect(err.code).toBe('not_found');
    expect(err.status).toBe(404);
    expect(err.message).toBe('Run not found.');
  });

  test('45200 → validation_failed 422 (executor_mode_invalid)', () => {
    const err = capture({ code: '45200', message: 'executor_mode_invalid' });
    expect(err.code).toBe('validation_failed');
    expect(err.status).toBe(422);
    expect(err.details).toEqual({ reason: 'executor_mode_invalid' });
  });

  test('45201 → environment_invalid 422 with exact copy', () => {
    const err = capture({ code: '45201', message: 'environment_invalid' });
    expect(err.code).toBe('environment_invalid');
    expect(err.status).toBe(422);
    expect(err.message).toBe('The selected environment is not configured for this Project.');
    expect(err.details).toEqual({ reason: 'environment_invalid' });
  });

  test('45202 → no_executable_steps 422 with the verbatim user message', () => {
    const err = capture({ code: '45202', message: 'no_executable_steps' });
    expect(err.code).toBe('no_executable_steps');
    expect(err.status).toBe(422);
    expect(err.message).toBe('Add at least one ATC step to this Test before starting a run.');
    expect(err.details).toEqual({ reason: 'no_executable_steps' });
  });

  test('45228 → conflict 409 when a passed verdict contradicts a failed or blocked step', () => {
    const err = capture({ code: '45228', message: 'finish_verdict_contradicts_results' });
    expect(err.code).toBe('conflict');
    expect(err.status).toBe(409);
    expect(err.message).toBe('A run with a failed or blocked step can only be finished as failed.');
    expect(err.details).toEqual({ reason: 'finish_verdict_contradicts_results' });
  });

  test('45208 → validation_failed 422 (run_outcome_invalid)', () => {
    const err = capture({ code: '45208', message: 'run_outcome_invalid' });
    expect(err.code).toBe('validation_failed');
    expect(err.status).toBe(422);
    expect(err.message).toBe('The outcome filter must be one of passed, failed, or aborted.');
    expect(err.details).toEqual({ reason: 'run_outcome_invalid' });
  });

  test('45209 → bad_request 400 with the route-level cursor copy (run_cursor_invalid)', () => {
    const err = capture({ code: '45209', message: 'run_cursor_invalid' });
    expect(err.code).toBe('bad_request');
    expect(err.status).toBe(400);
    // Byte-identical to the route's own malformed-cursor rejection: one cursor
    // contract, one answer, whichever layer catches it.
    expect(err.message).toBe('The cursor is not a valid page token.');
    expect(err.details).toEqual({ reason: 'run_cursor_invalid' });
  });

  test('unknown SQLSTATE → internal_error 500 passing the message through', () => {
    const err = capture({ code: '99999', message: 'boom' });
    expect(err.code).toBe('internal_error');
    expect(err.status).toBe(500);
    expect(err.message).toBe('boom');
  });

  test('45239 → conflict 409 (BK-223 conflicting step re-report)', () => {
    const err = capture({ code: '45239', message: 'run_step_conflict' });
    expect(err.code).toBe('conflict');
    expect(err.status).toBe(409);
    expect(err.details).toEqual({ reason: 'run_step_conflict' });
  });

  test('45240 → conflict 409 (BK-1995 start_token replayed with other CI details)', () => {
    const err = capture({ code: '45240', message: 'run_ci_context_conflict' });
    expect(err.code).toBe('conflict');
    expect(err.status).toBe(409);
    expect(err.details).toEqual({ reason: 'ci_context_conflict' });
    expect(err.message).toContain('start_token');
  });
});
