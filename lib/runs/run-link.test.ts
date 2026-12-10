import { describe, expect, it } from 'bun:test';
import { runHref, runLinkName } from './run-link';

describe('runHref', () => {
  it('builds the Run page address used by the workspace Runs index', () => {
    expect(runHref('storefront', 'run-1')).toBe('/projects/storefront/runs/run-1');
  });

  it.each([null, undefined, ''])('returns no address without a project slug (%p)', (slug) => {
    expect(runHref(slug, 'run-1')).toBeNull();
  });
});

describe('runLinkName', () => {
  it('names the Test, the outcome and the UTC start the row shows', () => {
    expect(runLinkName({ testTitle: 'Checkout regression', outcomeLabel: 'Failed', startedAt: '2026-12-10T09:05:33.000Z' }))
      .toBe('Open run of Checkout regression, Failed, started 2026-12-10 09:05:33');
  });

  it('names the Run identifier when the link text is the identifier', () => {
    expect(runLinkName({ testTitle: 'T', outcomeLabel: 'Passed', startedAt: '2026-12-10T09:05:00Z', runLabel: '0f3a9c21' }))
      .toBe('Open run 0f3a9c21 of T, Passed, started 2026-12-10 09:05:00');
  });

  it('gives two same-outcome Runs started in the same minute different names', () => {
    const a = runLinkName({ testTitle: 'T', outcomeLabel: 'Failed', startedAt: '2026-12-10T09:05:10Z' });
    const b = runLinkName({ testTitle: 'T', outcomeLabel: 'Failed', startedAt: '2026-12-10T09:05:50Z' });
    expect(a).not.toBe(b);
  });

  it('gives two Runs of one Test different names', () => {
    const a = runLinkName({ testTitle: 'T', outcomeLabel: 'Passed', startedAt: '2026-12-10T09:05:00Z' });
    const b = runLinkName({ testTitle: 'T', outcomeLabel: 'Passed', startedAt: '2026-12-10T09:06:00Z' });
    expect(a).not.toBe(b);
  });
});
