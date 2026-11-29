import type { AtcPosition } from '@lib/chat/entity-refs';
import type { AtcStatus } from '@lib/types';

// BK-2486 — shared parity fixture. `latest-run-result.test.ts` proves the TS
// rule (`pickLatestPosition` + `atcExecutionStatus`) returns `expected` for
// each case; `latest-run-result-rpc.test.ts` seeds the same cases in the
// database and proves `bunkai_atc_latest_results` (0148) returns the same.

export interface ParityCase {
  name: string
  positions: AtcPosition[]
  expected: AtcStatus
}

let seq = 0;

export function pos(over: Partial<AtcPosition> & Pick<AtcPosition, 'runId'>): AtcPosition {
  seq += 1;
  return {
    runStartedAt: '2026-11-24T10:00:00.000Z',
    runStatus: 'passed',
    positionId: `p-${String(seq).padStart(4, '0')}`,
    position: 1,
    positionStatus: 'passed',
    ...over,
  };
}

const MON = '2026-11-23T10:00:00.000Z';
const TUE = '2026-11-24T10:00:00.000Z';

export const PARITY_CASES: ParityCase[] = [
  { name: 'no Run reads unrun', positions: [], expected: 'unrun' },
  { name: 'passed position reads pass', positions: [pos({ runId: 'r1', positionStatus: 'passed' })], expected: 'pass' },
  { name: 'failed position reads fail', positions: [pos({ runId: 'r1', positionStatus: 'failed', runStatus: 'failed' })], expected: 'fail' },
  { name: 'blocked position reads blocked', positions: [pos({ runId: 'r1', positionStatus: 'blocked' })], expected: 'blocked' },
  { name: 'skipped position reads skipped', positions: [pos({ runId: 'r1', positionStatus: 'skipped' })], expected: 'skipped' },
  {
    name: 'a newer Run replaces an older result',
    positions: [
      pos({ runId: 'r1', runStartedAt: MON, positionStatus: 'failed' }),
      pos({ runId: 'r2', runStartedAt: TUE, positionStatus: 'passed' }),
    ],
    expected: 'pass',
  },
  {
    name: 'an older Run never overrides a newer one',
    positions: [
      pos({ runId: 'r1', runStartedAt: TUE, positionStatus: 'failed' }),
      pos({ runId: 'r2', runStartedAt: MON, positionStatus: 'passed' }),
    ],
    expected: 'fail',
  },
  {
    name: 'a running latest Run reads running',
    positions: [
      pos({ runId: 'r1', runStartedAt: MON, positionStatus: 'passed' }),
      pos({ runId: 'r2', runStartedAt: TUE, runStatus: 'running', positionStatus: 'pending' }),
    ],
    expected: 'running',
  },
  {
    name: 'a running Run reads running even when the ATC already failed in it',
    positions: [pos({ runId: 'r1', runStatus: 'running', positionStatus: 'failed' })],
    expected: 'running',
  },
  {
    name: 'an aborted Run before the ATC got a result reads skipped',
    positions: [
      pos({ runId: 'r1', runStartedAt: MON, positionStatus: 'passed' }),
      pos({ runId: 'r2', runStartedAt: TUE, runStatus: 'aborted', positionStatus: 'skipped' }),
    ],
    expected: 'skipped',
  },
  {
    name: 'an aborted Run after the ATC passed reads pass',
    positions: [pos({ runId: 'r1', runStatus: 'aborted', positionStatus: 'passed' })],
    expected: 'pass',
  },
  {
    name: 'the last position of a repeated ATC wins (fail after pass)',
    positions: [
      pos({ runId: 'r1', position: 1, positionStatus: 'passed' }),
      pos({ runId: 'r1', position: 3, positionStatus: 'failed', runStatus: 'failed' }),
    ],
    expected: 'fail',
  },
  {
    name: 'the last position of a repeated ATC wins (pass after fail)',
    positions: [
      pos({ runId: 'r1', position: 1, positionStatus: 'failed', runStatus: 'failed' }),
      pos({ runId: 'r1', position: 3, positionStatus: 'passed' }),
    ],
    expected: 'pass',
  },
  {
    name: 'a skipped tail after an abort reads skipped',
    positions: [
      pos({ runId: 'r1', position: 1, runStatus: 'aborted', positionStatus: 'passed' }),
      pos({ runId: 'r1', position: 3, runStatus: 'aborted', positionStatus: 'skipped' }),
    ],
    expected: 'skipped',
  },
  {
    name: 'a position without a result in a finished Run never reads pass',
    positions: [
      pos({ runId: 'r1', runStartedAt: MON, positionStatus: 'passed' }),
      pos({ runId: 'r2', runStartedAt: TUE, runStatus: 'passed', positionStatus: 'pending' }),
    ],
    expected: 'unrun',
  },
  {
    name: 'two Runs with the same start time resolve by the higher run id',
    positions: [
      pos({ runId: '00000000-0000-0000-0000-000000000001', positionStatus: 'passed' }),
      pos({ runId: '00000000-0000-0000-0000-000000000002', positionStatus: 'failed', runStatus: 'failed' }),
    ],
    expected: 'fail',
  },
  {
    name: 'the Run that started last wins over the one that finished last',
    positions: [
      pos({ runId: 'r1', runStartedAt: '2026-11-24T10:00:00.000Z', positionStatus: 'failed' }),
      pos({ runId: 'r2', runStartedAt: '2026-11-24T10:30:00.000Z', positionStatus: 'passed' }),
    ],
    expected: 'pass',
  },
];
