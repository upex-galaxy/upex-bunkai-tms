'use client';

import type { AcceptanceCriterion, AtcLayer, AtcPriority, AtcStatus, AtcTechnique, AtcUsageReport, UserStory } from '@lib/types';
import { parseAssertionsYaml, parseStepsMarkdown } from '@lib/atc-parse';
import { ATC_UNSPECIFIED_LABEL } from '@lib/atcs/list-filters';
import { latestResultName } from '@lib/atcs/status-label';
import { atcUsageLabel, formatPositions } from '@lib/atcs/usage';
import { Check, ListChecks, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

// Read-only live render of the ATC as test runners and AI agents will consume
// it — the mockup's "Live preview" pane (editor.jsx). Driven entirely by the
// editor's in-memory state, so it updates as you type. No data fetching, no
// mutation: a pure projection of the compose form.

interface AtcPreviewProps {
  id: string | null
  status: AtcStatus | null
  layer: AtcLayer
  // BK-399 — the ATC's read surface. `null` renders the verbatim
  // `Not specified`, which is what AC-03 and AC-08 assert on.
  technique: AtcTechnique | null
  priority: AtcPriority | null
  breadcrumb: string[]
  title: string
  story: UserStory | null
  acs: AcceptanceCriterion[]
  stepsMd: string
  assertionsYaml: string
  tags: string[]
  draft?: boolean
  // BK-571 — an archived ATC: the Used by report arrives from the server (the
  // usage endpoint is a reuse read and answers 404 for it; null when that read
  // failed), and nothing here is being edited, so the live-edit wording goes.
  archived?: { usage: AtcUsageReport | null }
}

export function AtcPreview({
  id,
  status,
  layer,
  technique,
  priority,
  breadcrumb,
  title,
  story,
  acs,
  stepsMd,
  assertionsYaml,
  tags,
  draft = false,
  archived,
}: AtcPreviewProps) {
  const steps = useMemo(() => parseStepsMarkdown(stepsMd), [stepsMd]);
  const assertions = useMemo(() => parseAssertionsYaml(assertionsYaml), [assertionsYaml]);
  const fetchedUsage = useAtcUsage(archived ? null : id);
  const usage = archived ? archived.usage : fetchedUsage;

  return (
    <aside className="flex h-full flex-col overflow-hidden bg-surface-1">
      {/* pane header */}
      <div className="flex h-9 flex-shrink-0 items-center justify-between border-b border-stroke-1 px-3">
        <span className="font-mono text-xs font-semibold uppercase tracking-wider text-fg-0">
          {archived ? 'Archived ATC' : 'Live preview'}
        </span>
        <span className="status-chip" data-status="running">read-only</span>
      </div>
      <div className="px-3 pb-1 pt-2 text-2xs text-fg-4">
        This is what test runners and AI agents will see.
      </div>

      {/* rendered card */}
      <div className="flex-1 overflow-auto p-3">
        <div className="card flex flex-col gap-4 p-4">
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-xs text-fg-3">{id ?? 'ATC-—'}</span>
              <span className="layer-chip" data-layer={layer.toLowerCase()}>{layer}</span>
              {draft
                ? <span className="status-chip" data-status="skipped">draft</span>
                : status
                  ? <span className="dot" data-status={status} role="img" aria-label={latestResultName(status)} title={latestResultName(status)} />
                  : null}
              {breadcrumb.length > 0 && (
                <span className="truncate font-mono text-2xs text-fg-4">
                  ·
                  {' '}
                  {breadcrumb.join(' › ')}
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold leading-snug text-fg-0">
              {title.trim() || <span className="text-fg-4">Untitled ATC</span>}
            </h2>
          </div>

          {/* BK-399 — classification. Always rendered, both for a saved ATC and
              a draft: the whole point of AC-08 is that "nobody has classified
              this yet" is an EXPLICIT state on the read surface, not a missing
              row a reader has to infer. */}
          <div className="flex flex-col gap-1.5">
            <PreviewAttribute
              label="Technique"
              value={technique}
              testId="atc-preview-technique"
            />
            <PreviewAttribute
              label="Priority"
              value={priority}
              testId="atc-preview-priority"
            />
          </div>

          {/* linked story + acs */}
          {story && (
            <div className="flex flex-col gap-2">
              <PreviewLabel>Linked user story</PreviewLabel>
              <div className="rounded-2 border border-stroke-1 bg-surface-2 p-2.5">
                <div className="font-mono text-xs font-semibold text-accent">
                  {story.external_id ?? story.id}
                </div>
                <div className="mt-0.5 text-sm leading-snug text-fg-1">{story.title}</div>
              </div>
              {acs.map(ac => (
                <div key={ac.id} className="flex items-start gap-2 text-sm">
                  <Check size={12} className="mt-0.5 shrink-0 text-signal-pass" />
                  <span className="font-mono text-xs text-fg-3">{ac.id}</span>
                  <span className="text-fg-1">{ac.title}</span>
                </div>
              ))}
            </div>
          )}

          {/* steps */}
          {steps.length > 0 && (
            <div className="flex flex-col gap-2">
              <PreviewLabel>Steps</PreviewLabel>
              <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
                {steps.map((s, i) => (
                  <li key={i} className="flex gap-2 text-sm text-fg-1">
                    <span className="font-mono text-xs text-fg-4">
                      {String(i + 1).padStart(2, '0')}
                      .
                    </span>
                    <span className="min-w-0 flex-1">{s.content}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* assertions */}
          {assertions.length > 0 && (
            <div className="flex flex-col gap-2">
              <PreviewLabel>Assertions</PreviewLabel>
              <div className="rounded-2 border border-stroke-2 bg-surface-0 p-2.5 font-mono text-xs">
                {assertions.map((a, i) => (
                  <div key={i} className="flex gap-2 text-fg-1">
                    <span className="select-none text-fg-4">{String(i + 1).padStart(2, '0')}</span>
                    <span className="min-w-0 flex-1 break-words">{a.content}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* used by tests (BK-22) — only for a saved ATC (a draft has no id
              to query). Read-only count + per-Test rows. Per-Test pass/fail
              status chip is DEFERRED until Runs data exists (master-design-plan
              §7 gate / §4.3 "Used-by deferred"); rows render neutral, mirroring
              the ratified BK-32/D10 approach. PO-PENDING: count = distinct
              Tests, one row per Test with positions joined (impl-plan §2 R3). */}
          {usage && (
            <div className="flex flex-col gap-2" data-testid="atc-usage">
              <div className="flex items-center justify-between">
                <PreviewLabel>Used by</PreviewLabel>
                <span className="font-mono text-2xs text-fg-4" data-testid="atc-usage-count">
                  {atcUsageLabel(usage.count)}
                </span>
              </div>
              {usage.used_in.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {usage.used_in.map(entry => (
                    <div
                      key={entry.test_id}
                      className="flex items-center gap-2 rounded-2 border border-stroke-2 bg-surface-2 px-3 py-2"
                    >
                      <ListChecks size={12} className="shrink-0 text-fg-4" />
                      <span className="min-w-0 flex-1 truncate text-sm text-fg-1">{entry.title}</span>
                      <span className="shrink-0 font-mono text-2xs text-fg-4">
                        {formatPositions(entry.positions)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* tags */}
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map(t => (
                <span
                  key={t}
                  className="inline-flex items-center rounded-1 border border-stroke-1 bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* footer */}
      <div className="flex flex-shrink-0 items-center justify-between border-t border-stroke-1 bg-surface-0 px-3 py-2 text-2xs">
        <span className="font-mono text-fg-4">schema · atc.v1</span>
        {!archived && (
          <span className="inline-flex items-center gap-1 text-fg-3">
            <Sparkles size={10} className="text-accent" />
            Updated live as you edit
          </span>
        )}
      </div>
    </aside>
  );
}

// BK-22 — fetch the "used in N tests" report for a SAVED ATC. A draft ATC has
// `id === null` (or the display "ATC-—" placeholder), so we only query when the
// id is a real UUID. Cookie-session auth carries through the fetch. On any
// failure we render nothing (the section is additive, never blocks the editor).
function useAtcUsage(id: string | null): AtcUsageReport | null {
  const [usage, setUsage] = useState<AtcUsageReport | null>(null);

  useEffect(() => {
    if (!id || !UUID_RE.test(id)) {
      setUsage(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/v1/atcs/${id}/usage`, { signal: controller.signal })
      .then(async res => (res.ok ? res.json() : null))
      .then((data: AtcUsageReport | null) => {
        if (data && typeof data.count === 'number' && Array.isArray(data.used_in)) {
          setUsage(data);
        }
      })
      .catch(() => {
        // Aborted or network error — leave the section unrendered.
      });
    return () => controller.abort();
  }, [id]);

  return usage;
}

// BK-399 — one classification row: the field label plus its value, or the
// verbatim unset copy in the muted foreground token so "unset" reads as a real
// state rather than a value someone typed.
function PreviewAttribute({
  label,
  value,
  testId,
}: {
  label: string
  value: string | null
  testId: string
}) {
  return (
    <div className="flex items-center gap-2">
      <PreviewLabel>{label}</PreviewLabel>
      <span
        data-testid={testId}
        className={value === null ? 'text-sm text-fg-4' : 'text-sm text-fg-1'}
      >
        {value ?? ATC_UNSPECIFIED_LABEL}
      </span>
    </div>
  );
}

function PreviewLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-2xs font-semibold uppercase tracking-wider text-fg-3">
      {children}
    </span>
  );
}
