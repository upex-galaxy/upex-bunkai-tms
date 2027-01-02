import { TestPlanArchivedBadge } from '@components/test-plans/TestPlanArchivedBadge';
import { ChainedAtcCard } from '@components/tests/ChainedAtcCard';
import { TestReorderClient } from '@components/tests/TestReorderClient';
import { TestTagEditor } from '@components/tests/TestTagEditor';
import Link from 'next/link';

// BK-32 — expanded Test view, the "Steps" tab of the Test detail route. A
// presentational server component: a pure projection of the composed RPC
// payload. The chain is read-only EXCEPT when the viewer can reorder (BK-28,
// member+) — then the chain region is delegated to the interactive
// `TestReorderClient` (drag-reorder + Save). Shape mirrors
// `ExpandedTestSchema` in `app/api/v1/tests/[id]/route.openapi.ts`.
//
// BK-37 moved the header (back link, breadcrumb, Start run, ATC count) up into
// `tests/[testId]/layout.tsx`, where it is shared with the Run History tab. What
// stays here is the tab's own content: the tags row + the ATC chain.

export interface ChainedStep {
  id: string
  position: number
  content: string
  input_data: string | null
  expected: string | null
}

export interface ChainedAssertion {
  id: string
  position: number
  content: string
}

export interface ChainedAtc {
  position: number
  step_id: string
  id: string
  slug: string
  title: string
  layer: 'UI' | 'API' | 'Unit'
  status: string
  // BK-571 — set when the chain step points at an archived ATC. The step stays.
  archived_at: string | null
  steps: ChainedStep[]
  assertions: ChainedAssertion[]
}

export interface ExpandedTest {
  id: string
  workspace_id: string
  title: string
  version: number
  // BK-33 — the Test's tag set (reserved suite tags + custom tags). May be empty.
  tags: string[]
  created_at: string
  updated_at: string
  // BK-596 — set while archived. The Test keeps resolving, read-only.
  archived_at: string | null
  archived_by: string | null
  // BK-596 — what the archive confirmation names.
  run_count: number
  plans: { id: string, name: string, status: string, archived_at: string | null }[]
  atc_count: number
  atcs: ChainedAtc[]
}

interface TestDetailViewProps {
  test: ExpandedTest
  projectSlug: string
  // BK-28 — member/admin/owner may drag-reorder the chain; viewers get the
  // read-only projection with no drag handles (affordance hidden). BK-33 reuses
  // this same member+ gate as `canEdit` for the tag editor.
  canReorder?: boolean
}

export function TestDetailView({ test, projectSlug, canReorder: canWrite = false }: TestDetailViewProps) {
  const tags = test.tags ?? [];
  // BK-596 (AC-06) — an archived Test is frozen: no tag editor, no drag handles.
  const canReorder = canWrite && test.archived_at == null;
  return (
    <div
      data-testid="test-detail-view"
      className="flex flex-1 flex-col overflow-hidden"
    >
      {/* BK-33 — tags row: read-only chips (AtcPreview idiom) plus, for members+,
          an inline "Edit tags" affordance that opens the TestTagEditor. Sits in
          the SAME centered reading column as the header + chain. Hidden entirely
          for a viewer with no tags (nothing to show, nothing to edit). */}
      {(tags.length > 0 || canReorder) && (
        <div className="flex flex-shrink-0 items-center border-b border-stroke-1 px-4 py-1.5">
          <div className="mx-auto flex w-full max-w-[820px] flex-wrap items-center gap-1.5">
            {tags.length > 0
              ? (
                  tags.map(t => (
                    <span
                      key={t}
                      data-testid={`test-detail-tag-${t}`}
                      className="inline-flex items-center rounded-1 border border-stroke-1 bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2"
                    >
                      {t}
                    </span>
                  ))
                )
              : (
                  <span data-testid="test-detail-tags-empty" className="text-2xs italic text-fg-4">
                    No tags
                  </span>
                )}
            {canReorder && (
              <TestTagEditor
                testId={test.id}
                version={test.version}
                initialTags={tags}
              />
            )}
          </div>
        </div>
      )}

      {/* ordered chain of expanded ATCs (already ordered by the RPC). Centered
          max-width reading column, aligned with the layout's header content. */}
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-[820px] flex-col gap-3">
          {test.plans.length > 0 && (
            <div data-testid="test-detail-plans" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
              <span className="text-fg-3">{test.plans.length === 1 ? 'Test Plan' : 'Test Plans'}</span>
              {test.plans.map(plan => (
                <span key={plan.id} className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                  <Link
                    href={`/projects/${projectSlug}/plans/${plan.id}`}
                    data-testid={`test-detail-plan-${plan.id}`}
                    className={`truncate font-medium hover:underline focus-visible:underline ${plan.archived_at ? 'text-fg-2' : 'text-fg-0'}`}
                  >
                    {plan.name}
                  </Link>
                  {plan.archived_at && <TestPlanArchivedBadge testId={`test-detail-plan-archived-${plan.id}`} />}
                </span>
              ))}
            </div>
          )}
          {canReorder
            ? (
                // Key on id+version so a router.refresh() that brings fresh server
                // data (e.g. after a conflict reload) REMOUNTS with clean baseline
                // state instead of keeping the stale local order.
                <TestReorderClient key={`${test.id}:${test.version}`} test={test} projectSlug={projectSlug} />
              )
            : test.atcs.map(atc => (
                <ChainedAtcCard key={atc.step_id} atc={atc} projectSlug={projectSlug} />
              ))}
        </div>
      </div>
    </div>
  );
}
