import type { Config, SyncOptions } from './sync-jira-issues.ts';

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
  adfToMarkdown,
  classifyCoverageLinks,
  classifyQaArtifactEpic,
  DEFAULT_QA_ARTIFACT_LABEL,
  defaultSweepEntries,
  emptyResult,
  higherAltitudeLabel,
  outOfScopeTypeNames,
  routeIssueByKey,
} from './sync-jira-issues.ts';

// ---------------------------------------------------------------------------
// Shared fixtures (pure objects — no network, no file writes)
// ---------------------------------------------------------------------------

/** Minimal work-type entry matching the shape `loadRegistry()` produces. */
function entry(over: Record<string, unknown>): Record<string, unknown> {
  return {
    slug: 'story',
    jiraIssueType: 'Story',
    sync: 'never',
    recommended: false,
    coverable: false,
    container: false,
    role: null,
    content: null,
    defectLinkTypes: [],
    localDir: null,
    ...over,
  };
}

/** Builds a Registry (list + byJiraType + bySlug) from plain entries. */
function makeRegistry(entries: Array<Record<string, unknown>>): never {
  const byJiraType = new Map<string, unknown>();
  const bySlug = new Map<string, unknown>();
  for (const e of entries) {
    byJiraType.set(e.jiraIssueType as string, e);
    bySlug.set(e.slug as string, e);
  }
  return { list: entries, byJiraType, bySlug } as never;
}

/** The registry shape this repo ships for coverage discovery. */
const coverageRegistry = makeRegistry([
  entry({ slug: 'story', jiraIssueType: 'Story', sync: 'default', coverable: true }),
  entry({ slug: 'bug', jiraIssueType: 'Bug', sync: 'default' }),
  entry({ slug: 'epic', jiraIssueType: 'Epic', sync: 'default', container: true }),
  entry({ slug: 'defect', jiraIssueType: 'Defect', sync: 'discovery', coverable: true }),
  entry({ slug: 'test_plan', jiraIssueType: 'Test Plan', sync: 'discovery', role: 'atp' }),
  entry({ slug: 'test_execution', jiraIssueType: 'Test Execution', sync: 'discovery', role: 'atr' }),
  entry({ slug: 're_test_execution', jiraIssueType: 'Re-Test Execution', sync: 'discovery', role: 'atr' }),
  entry({ slug: 'test_set', jiraIssueType: 'Test Set', sync: 'never' }),
  entry({ slug: 'test_case', jiraIssueType: 'Test', sync: 'never' }),
]);

/** An issue whose links point at the given (issueType, summary) pairs. */
function issueWithLinks(links: Array<{ type: string, summary: string, key?: string }>): never {
  return {
    key: 'PROJ-1',
    fields: {
      summary: 'A story',
      issuelinks: links.map((l, i) => ({
        id: String(i),
        type: { id: '10', name: 'Test', inward: 'is tested by', outward: 'tests' },
        inwardIssue: {
          key: l.key ?? `PROJ-${100 + i}`,
          fields: { summary: l.summary, issuetype: { name: l.type, subtask: false } },
        },
      })),
    },
  } as never;
}

// ---------------------------------------------------------------------------
// QA-artifact epic classifier (three signals, descending confidence)
// ---------------------------------------------------------------------------

describe('classifyQaArtifactEpic', () => {
  const cfg = { label: DEFAULT_QA_ARTIFACT_LABEL, cachedKeys: new Set(['PROJ-900']) };
  const epic = (over: Record<string, unknown>): never =>
    ({ key: 'PROJ-1', fields: { summary: 'Checkout', labels: [], ...over } }) as never;

  test('a product epic is not an artifact bucket', () => {
    expect(classifyQaArtifactEpic(epic({}), cfg)).toBeNull();
  });

  test('the label is authoritative', () => {
    expect(classifyQaArtifactEpic(epic({ labels: ['QA-Artifact'] }), cfg)).toEqual({ via: 'label' });
  });

  test('a cached qa_epics key is recognized without the label', () => {
    const e = { key: 'PROJ-900', fields: { summary: 'Anything', labels: [] } } as never;
    expect(classifyQaArtifactEpic(e, cfg)).toEqual({ via: 'cached-key' });
  });

  test('falls back to the QA name prefix, reporting the weaker signal', () => {
    expect(classifyQaArtifactEpic(epic({ summary: 'QA Test Repository' }), cfg))
      .toEqual({ via: 'name-prefix' });
  });

  test('the label wins over the prefix so the signal is never downgraded', () => {
    const e = epic({ summary: 'QA Test Repository', labels: ['QA-Artifact'] });
    expect(classifyQaArtifactEpic(e, cfg)).toEqual({ via: 'label' });
  });

  test('"QA" without a trailing space is a product epic', () => {
    // "QAlity Dashboard" must not be swept up by the prefix heuristic.
    expect(classifyQaArtifactEpic(epic({ summary: 'QAlity Dashboard' }), cfg)).toBeNull();
  });

  test('tolerates an epic with no labels field', () => {
    const e = { key: 'PROJ-2', fields: { summary: 'Checkout' } } as never;
    expect(classifyQaArtifactEpic(e, cfg)).toBeNull();
  });

  test('honours a project-specific label instead of the default', () => {
    const custom = { label: 'proceso-qa', cachedKeys: new Set<string>() };
    expect(classifyQaArtifactEpic(epic({ labels: ['proceso-qa'] }), custom)).toEqual({ via: 'label' });
    expect(classifyQaArtifactEpic(epic({ labels: ['QA-Artifact'] }), custom)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Altitude guard (title-prefix classification of linked Plans / Executions)
// ---------------------------------------------------------------------------

describe('higherAltitudeLabel', () => {
  test('sprint-altitude for STP and STR', () => {
    expect(higherAltitudeLabel('STP: Sprint 4 test plan')).toBe('sprint-altitude');
    expect(higherAltitudeLabel('str: sprint 4 results')).toBe('sprint-altitude');
  });

  test('feature-altitude for FTP and the legacy FTR', () => {
    expect(higherAltitudeLabel('FTP: Checkout feature plan')).toBe('feature-altitude');
    expect(higherAltitudeLabel('FTR: Checkout feature results')).toBe('feature-altitude');
  });

  test('master-plan-altitude for MTP', () => {
    expect(higherAltitudeLabel('MTP: Master test plan')).toBe('master-plan-altitude');
  });
});

describe('classifyCoverageLinks — altitude guard', () => {
  test('an ATP: Test Plan feeds the atp bucket', () => {
    const { atp, skipped } = classifyCoverageLinks(
      issueWithLinks([{ type: 'Test Plan', summary: 'ATP: PROJ-1: login plan' }]),
      coverageRegistry,
    );
    expect(atp).toHaveLength(1);
    expect(skipped).toHaveLength(0);
  });

  test('an unprefixed Test Plan keeps the legacy behavior (backward compat)', () => {
    const { atp } = classifyCoverageLinks(
      issueWithLinks([{ type: 'Test Plan', summary: 'Login test plan' }]),
      coverageRegistry,
    );
    expect(atp).toHaveLength(1);
  });

  test('higher-altitude Plans are skipped, never materialized as the ATP', () => {
    for (const summary of ['FTP: Checkout plan', 'STP: Sprint 4 plan', 'MTP: Master plan']) {
      const { atp, skipped } = classifyCoverageLinks(
        issueWithLinks([{ type: 'Test Plan', summary }]),
        coverageRegistry,
      );
      expect(atp).toHaveLength(0);
      expect(skipped).toEqual([expect.objectContaining({ role: 'ATP', summary })]);
    }
  });

  test('an STR: Execution is skipped while a ReTest: Execution counts as ATR', () => {
    const { atr, skipped } = classifyCoverageLinks(
      issueWithLinks([
        { type: 'Test Execution', summary: 'STR: Sprint 4 results' },
        { type: 'Re-Test Execution', summary: 'ReTest: PROJ-1 login' },
      ]),
      coverageRegistry,
    );
    expect(atr).toHaveLength(1);
    expect(atr[0].summary).toBe('ReTest: PROJ-1 login');
    expect(skipped).toEqual([expect.objectContaining({ role: 'ATR' })]);
  });

  test('the legacy FTR prefix still guards pre-migration Executions', () => {
    const { atr, skipped } = classifyCoverageLinks(
      issueWithLinks([{ type: 'Test Execution', summary: 'FTR: Checkout results' }]),
      coverageRegistry,
    );
    expect(atr).toHaveLength(0);
    expect(skipped).toHaveLength(1);
  });

  test('only ATS: Sets are bucketed — feature-level TS: Sets stay ignored', () => {
    const { sets } = classifyCoverageLinks(
      issueWithLinks([
        { type: 'Test Set', summary: 'ATS: PROJ-1: login set' },
        { type: 'Test Set', summary: 'TS: Checkout regression set' },
      ]),
      coverageRegistry,
    );
    expect(sets).toHaveLength(1);
    expect(sets[0].summary).toBe('ATS: PROJ-1: login set');
  });

  test('linked Tests land in the tests bucket', () => {
    const { tests } = classifyCoverageLinks(
      issueWithLinks([{ type: 'Test', summary: 'TC: login happy path' }]),
      coverageRegistry,
    );
    expect(tests).toHaveLength(1);
  });

  test('prefixes match case-insensitively and tolerate leading whitespace', () => {
    const { skipped } = classifyCoverageLinks(
      issueWithLinks([{ type: 'Test Plan', summary: '  stp: sprint plan' }]),
      coverageRegistry,
    );
    expect(skipped).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Declarative pull scope (registry-driven sweep + out-of-scope advisory)
// ---------------------------------------------------------------------------

describe('defaultSweepEntries', () => {
  const reg = makeRegistry([
    entry({ slug: 'epic', jiraIssueType: 'Epic', sync: 'default', container: true }),
    entry({ slug: 'story', jiraIssueType: 'Story', sync: 'default' }),
    entry({ slug: 'bug', jiraIssueType: 'Bug', sync: 'default' }),
    entry({ slug: 'defect', jiraIssueType: 'Defect', sync: 'discovery' }),
    entry({ slug: 'improvement', jiraIssueType: 'Improvement', sync: 'optional' }),
    entry({ slug: 'test_case', jiraIssueType: 'Test', sync: 'never' }),
  ]);

  test('sweeps sync: default types but never Epic/Story (syncAll already walks them)', () => {
    const slugs = defaultSweepEntries(reg).map((e: { slug: string }) => e.slug);
    expect(slugs).toEqual(['bug']);
  });

  test('a widened registry sweeps the extra default type', () => {
    const widened = makeRegistry([
      entry({ slug: 'story', jiraIssueType: 'Story', sync: 'default' }),
      entry({ slug: 'bug', jiraIssueType: 'Bug', sync: 'default' }),
      entry({ slug: 'tech_debt', jiraIssueType: 'Tech Debt', sync: 'default' }),
    ]);
    const slugs = defaultSweepEntries(widened).map((e: { slug: string }) => e.slug);
    expect(slugs).toEqual(['bug', 'tech_debt']);
  });
});

describe('outOfScopeTypeNames', () => {
  const reg = makeRegistry([
    entry({ slug: 'story', jiraIssueType: 'Story', sync: 'default' }),
    entry({ slug: 'bug', jiraIssueType: 'Bug', sync: 'default' }),
    entry({ slug: 'defect', jiraIssueType: 'Defect', sync: 'discovery' }),
    entry({ slug: 'test_case', jiraIssueType: 'Test', sync: 'never' }),
    entry({ slug: 'improvement', jiraIssueType: 'Improvement', sync: 'optional' }),
    entry({ slug: 'tech_story', jiraIssueType: 'Tech Story', sync: 'optional' }),
  ]);
  const present = ['Story', 'Bug', 'Defect', 'Test', 'Improvement', 'Tech Story'];

  test('default, discovery and test_case types are in scope; optional types are named', () => {
    expect(outOfScopeTypeNames(present, reg, [])).toEqual(['Improvement', 'Tech Story']);
  });

  test('a --types slug pulls its type back into scope', () => {
    expect(outOfScopeTypeNames(present, reg, ['improvement'])).toEqual(['Tech Story']);
  });

  test('dash-form slugs normalize to the underscore registry key', () => {
    expect(outOfScopeTypeNames(present, reg, ['tech-story'])).toEqual(['Improvement']);
  });

  test('an unknown slug is ignored rather than throwing', () => {
    expect(outOfScopeTypeNames(present, reg, ['nope'])).toEqual(['Improvement', 'Tech Story']);
  });

  test('a type unknown to the registry is reported as out of scope', () => {
    expect(outOfScopeTypeNames(['Story', 'Task'], reg, [])).toEqual(['Task']);
  });

  test('empty when everything present is covered', () => {
    expect(outOfScopeTypeNames(['Story', 'Bug', 'Defect', 'Test'], reg, [])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// BK-502 — `--include-comments` silently dropped for non-coverable work types
//
// Drives the REAL `routeIssueByKey` -> `syncStandaloneIssue` path (not a
// standalone helper) against a throwaway HTTP server speaking the Jira REST
// shapes, and against the project's own `.agents/jira-required.yaml` (loaded
// internally by `loadRegistry()` — not a fixture). `Bug` and `Test` are
// declared `coverable: false` there, so both route through the flat,
// single-file branch that used to ignore `options.includeComments` outright.
// ---------------------------------------------------------------------------

describe('BK-502 — --include-comments on flat (non-coverable) work types', () => {
  /** Minimal fake Jira: issue probe/fetch + comment list, keyed by issue key. */
  function fakeJira(key: string, issueType: string, summary: string, comments: Array<{ author: string, body: string, created: string }>) {
    return Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === `/rest/api/3/issue/${key}/comment`) {
          return Response.json({
            total: comments.length,
            comments: comments.map((c, i) => ({
              id: String(i),
              author: { accountId: `acc-${i}`, displayName: c.author },
              body: c.body,
              created: c.created,
              updated: c.created,
            })),
          });
        }
        if (url.pathname === `/rest/api/3/issue/${key}`) {
          return Response.json({
            id: '9001',
            key,
            self: url.toString(),
            fields: {
              summary,
              description: null,
              status: { name: 'Open', statusCategory: { name: 'To Do', colorName: 'blue-gray' } },
              priority: { name: 'Medium', id: '3' },
              labels: [],
              created: '2026-08-01T00:00:00.000Z',
              updated: '2026-08-01T00:00:00.000Z',
              reporter: { accountId: 'r', displayName: 'Reporter' },
              assignee: null,
              issuetype: { name: issueType, subtask: false },
              issuelinks: [],
              components: [],
            },
          });
        }
        return new Response('not found', { status: 404 });
      },
    });
  }

  function fakeConfig(server: ReturnType<typeof Bun.serve>, outputDir: string): Config {
    return {
      baseUrl: server.url.origin,
      displayUrl: server.url.origin,
      email: 'test@example.com',
      apiToken: 'token',
      project: 'BK',
      projectKeySource: 'project.yaml',
      instanceSource: 'project.yaml',
      instanceWarning: null,
      outputDir,
    };
  }

  function readOnlyFileUnder(dir: string): string {
    const [name] = readdirSync(dir);
    return readFileSync(join(dir, name), 'utf-8');
  }

  test('a Bug (coverable: false) embeds fetched comments in its single flat file', async () => {
    const key = 'BK-9001';
    const server = fakeJira(key, 'Bug', 'A flat-file bug', [
      { author: 'Benjamin Segovia', body: 'QA RETEST: FAILED — reopening.', created: '2026-08-26T10:00:00.000Z' },
    ]);
    const outputDir = mkdtempSync(join(tmpdir(), 'bk-502-bug-'));
    const options: SyncOptions = { issueType: 'stories', includeComments: true, dryRun: false, json: true };
    const result = emptyResult();

    try {
      await routeIssueByKey(fakeConfig(server, outputDir), key, options, result);
    }
    finally {
      void server.stop(true);
    }

    expect(result.warnings).toEqual([]);
    const content = readOnlyFileUnder(join(outputDir, 'bugs'));
    expect(content).toContain('## Comments');
    expect(content).toContain('Benjamin Segovia');
    expect(content).toContain('QA RETEST: FAILED');
    // The comment section must land before the sync footer, inside the one file.
    expect(content.indexOf('## Comments')).toBeLessThan(content.indexOf('_Synced from Jira by sync-jira-issues_'));

    rmSync(outputDir, { recursive: true, force: true });
  });

  test('a Test (coverable: false, different content strategy) also gets its comments — proves this is registry-driven, not a Bug-only special case', async () => {
    const key = 'BK-9002';
    const server = fakeJira(key, 'Test', 'A flat-file test case', [
      { author: 'QA Bot', body: 'Automation note.', created: '2026-08-20T09:00:00.000Z' },
    ]);
    const outputDir = mkdtempSync(join(tmpdir(), 'bk-502-test-'));
    const options: SyncOptions = { issueType: 'stories', includeComments: true, dryRun: false, json: true };
    const result = emptyResult();

    try {
      await routeIssueByKey(fakeConfig(server, outputDir), key, options, result);
    }
    finally {
      void server.stop(true);
    }

    const content = readOnlyFileUnder(join(outputDir, 'tests'));
    expect(content).toContain('## Comments');
    expect(content).toContain('QA Bot');

    rmSync(outputDir, { recursive: true, force: true });
  });

  test('without --include-comments the flat file carries no Comments section', async () => {
    const key = 'BK-9003';
    const server = fakeJira(key, 'Bug', 'Another flat-file bug', [
      { author: 'Someone', body: 'Should not appear.', created: '2026-08-20T09:00:00.000Z' },
    ]);
    const outputDir = mkdtempSync(join(tmpdir(), 'bk-502-off-'));
    const options: SyncOptions = { issueType: 'stories', includeComments: false, dryRun: false, json: true };
    const result = emptyResult();

    try {
      await routeIssueByKey(fakeConfig(server, outputDir), key, options, result);
    }
    finally {
      void server.stop(true);
    }

    const content = readOnlyFileUnder(join(outputDir, 'bugs'));
    expect(content).not.toContain('## Comments');
    expect(content).not.toContain('Should not appear');

    rmSync(outputDir, { recursive: true, force: true });
  });
});

describe('adfToMarkdown — identifiers and emphasis', () => {
  type AdfInput = Parameters<typeof adfToMarkdown>[0];
  function doc(...content: Array<{ type: string, text?: string, marks?: Array<{ type: string }> }>): AdfInput {
    return { type: 'doc', version: 1, content: [{ type: 'paragraph', content }] } as unknown as AdfInput;
  }

  test('keeps underscores in plain and code text', () => {
    const md = adfToMarkdown(doc(
      { type: 'text', text: 'POST {project_id, jql}', marks: [{ type: 'code' }] },
      { type: 'text', text: ' then revoke_pats and acceptance_test_plan' },
    ));
    expect(md).toBe('`POST {project_id, jql}` then revoke_pats and acceptance_test_plan');
  });

  test('renders ADF strong and em marks once', () => {
    const md = adfToMarkdown(doc(
      { type: 'text', text: 'Result', marks: [{ type: 'strong' }] },
      { type: 'text', text: ' and ' },
      { type: 'text', text: 'note', marks: [{ type: 'em' }] },
    ));
    expect(md).toBe('**Result** and *note*');
  });

  test('still converts wiki emphasis in a plain string field', () => {
    expect(adfToMarkdown('h3. Title\n*bold* and _italic_')).toBe('### Title\n**bold** and *italic*');
  });

  test('leaves identifiers and markdown bold alone in a plain string field', () => {
    expect(adfToMarkdown('set project_id and revoke_pats, keep **strong**')).toBe('set project_id and revoke_pats, keep **strong**');
  });
});
