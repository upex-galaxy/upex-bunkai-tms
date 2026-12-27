import type { CoverageModule } from '@lib/coverage/coverage-view';
import { heatBucketForCount } from '@lib/metrics/defect-heatmap';
import { describe, expect, it } from 'bun:test';
import { bugDensityOverlay, coverageOverlay, fitLabel, MIND_MAP_LEGENDS } from './overlay';

function mod(total: number, uncovered: number, notRun: number): CoverageModule {
  const status = total === 0 ? 'no_acs' : uncovered > 0 ? 'uncovered' : notRun > 0 ? 'not_run' : 'fully_covered';
  return { module_id: 'm', module_name: 'M', ac_total: total, ac_uncovered: uncovered, ac_not_run: notRun, ac_executed: total - uncovered - notRun, status };
}

describe('coverageOverlay', () => {
  it.each([
    [4, 0, 0, '4/4 · covered', 'var(--pass)', '4/4 acceptance criteria with an ATC, Fully covered'],
    [4, 0, 2, '4/4 · never run', 'var(--skipped)', '4/4 acceptance criteria with an ATC, 2 never run'],
    [4, 0, 4, '4/4 · never run', 'var(--skipped)', '4/4 acceptance criteria with an ATC, Bound, never run'],
    [4, 1, 2, '3/4 · gap', 'var(--fail)', '3/4 acceptance criteria with an ATC, 1 uncovered'],
    [4, 4, 0, '0/4 · gap', 'var(--fail)', '0/4 acceptance criteria with an ATC, No coverage'],
    [0, 0, 0, 'no ACs', 'var(--stroke-strong)', 'No ACs yet'],
  ])('total %i, uncovered %i, not run %i reads "%s"', (total, uncovered, notRun, annotation, accent, description) => {
    expect(coverageOverlay(mod(total, uncovered, notRun))).toEqual({ annotation, accent, description });
  });
});

describe('bugDensityOverlay', () => {
  it.each([
    [0, '0 · Clean', 'var(--stroke-strong)', '0 bugs in the last 30 days, Clean'],
    [1, '1 · Low', 'var(--fg-3)', '1 bug in the last 30 days, Low'],
    [2, '2 · Low', 'var(--fg-3)', '2 bugs in the last 30 days, Low'],
    [3, '3 · Elevated', 'var(--blocked)', '3 bugs in the last 30 days, Elevated'],
    [4, '4 · Elevated', 'var(--blocked)', '4 bugs in the last 30 days, Elevated'],
    [5, '5 · Hotspot', 'var(--fail)', '5 bugs in the last 30 days, Hotspot'],
  ])('%i bugs read "%s"', (count, annotation, accent, description) => {
    expect(bugDensityOverlay({ defect_count: count, heat: heatBucketForCount(count) })).toEqual({ annotation, accent, description });
  });
});

describe('MIND_MAP_LEGENDS', () => {
  it('lists the coverage states and says whose stories count', () => {
    expect(MIND_MAP_LEGENDS.coverage.entries.map(([label]) => label)).toEqual(['Covered', 'Never run', 'Gap', 'No ACs']);
    expect(MIND_MAP_LEGENDS.coverage.note).toBe('Counts each Module\'s own user stories');
  });

  it('lists the heat buckets and says the window and the roll-up', () => {
    expect(MIND_MAP_LEGENDS['bug-density'].entries.map(([label]) => label)).toEqual(['Clean (0)', 'Low (1-2)', 'Elevated (3-4)', 'Hotspot (5+)']);
    expect(MIND_MAP_LEGENDS['bug-density'].note).toBe('Bugs of any status filed in the last 30 days, sub-Modules included');
  });
});

describe('fitLabel', () => {
  it('leaves a name that fits alone and cuts a longer one to the room given', () => {
    expect(fitLabel('Checkout', 8)).toBe('Checkout');
    expect(fitLabel('Checkout payments', 8)).toBe('Checkou…');
    expect(fitLabel('Pay and go', 5)).toBe('Pay…');
  });

  it('counts wide characters as two columns and never splits one', () => {
    expect(fitLabel('分解分解', 8)).toBe('分解分解');
    expect(fitLabel('分解分解', 6)).toBe('分解…');
    expect(fitLabel('🧪🧪🧪', 4)).toBe('🧪…');
  });
});
