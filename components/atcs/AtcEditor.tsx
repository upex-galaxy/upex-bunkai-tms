'use client';

import type { AcceptanceCriterion, Atc, AtcAssertion, AtcLayer, AtcPriority, AtcStep, AtcTechnique, Module, UserStory } from '@lib/types';
import { useWorkbench } from '@app/(app)/projects/[projectSlug]/workbench-context';
import { AnchoringPanel } from '@components/atcs/AnchoringPanel';
import { ArchiveAtcOverlay } from '@components/atcs/ArchiveAtcDialog';
import { AtcPreview } from '@components/atcs/AtcPreview';
import { AuthoringFormatHint } from '@components/atcs/AuthoringFormatHint';
import { useSaveShortcut } from '@components/atcs/useSaveShortcut';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Select } from '@components/ui/select';
import { assertionsToYaml, stepsToMarkdown } from '@lib/atc-parse';
import { canAddTag, TAG_CAP_MESSAGE, tagCapReached, TITLE_MESSAGE, titleValid } from '@lib/atcs/builder-guards';
import { duplicateAtc } from '@lib/atcs/duplicate-client';
import { ATC_UNSPECIFIED_LABEL } from '@lib/atcs/list-filters';
import { saveShortcutHint, saveShortcutKeys } from '@lib/atcs/save-shortcut';
import { latestResultName } from '@lib/atcs/status-label';
import { atcSaveConfirmation } from '@lib/atcs/usage';
import { ATC_PRIORITIES, ATC_TECHNIQUES } from '@lib/atcs/validation';
import { cn, shortSlug } from '@lib/utils';
import { Archive, ChevronLeft, Files, Save } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';

const StepEditor = dynamic(
  async () => import('@components/atcs/StepEditor').then(m => m.StepEditor),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[280px] items-center justify-center rounded-3 border border-stroke-2 bg-surface-2 text-xs text-fg-3">
        Loading Monaco editor…
      </div>
    ),
  },
);

export interface AtcSaveInput {
  atcId: string
  projectSlug: string
  title: string
  layer: string
  tags: string[]
  // BK-399 — REQUIRED keys, nullable values. `bunkai_update_atc` full-replaces
  // both columns on every call, so an editor that forgets to send them clears a
  // classification the user set elsewhere. Required keys make that omission a
  // type error here rather than silent data loss at save time.
  technique: AtcTechnique | null
  priority: AtcPriority | null
  userStoryId: string
  stepsMarkdown: string
  assertionsYaml: string
  acIds: string[]
}

export type AtcSaveResult
  = | { ok: true, affectedTestCount: number, archivedTestCount?: number }
    | { ok: false, error: string };

interface AtcEditorProps {
  atc: Atc
  module: Module | null
  modulePath: string
  initialSteps: AtcStep[]
  initialAssertions: AtcAssertion[]
  initialAcIds: string[]
  stories: UserStory[]
  storyAcs: Record<string, AcceptanceCriterion[]>
  projectSlug: string
  onSave: (input: AtcSaveInput) => Promise<AtcSaveResult>
}

const LAYERS: AtcLayer[] = ['UI', 'API', 'Unit'];

export function AtcEditor({
  atc,
  module,
  modulePath,
  initialSteps,
  initialAssertions,
  initialAcIds,
  stories,
  storyAcs,
  projectSlug,
  onSave,
}: AtcEditorProps) {
  const router = useRouter();
  const { canCreate } = useWorkbench();
  const [isPending, startTransition] = useTransition();
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [title, setTitle] = useState(atc.title);
  const [layer, setLayer] = useState<AtcLayer>(atc.layer);
  // BK-399 — seeded from the LOADED ATC so an existing classification survives
  // a save that never touches these controls. `null` renders (and round-trips
  // as) the unset state.
  const [technique, setTechnique] = useState<AtcTechnique | null>(atc.technique);
  const [priority, setPriority] = useState<AtcPriority | null>(atc.priority);
  const [tags, setTags] = useState<string[]>(atc.tags);
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [storyId, setStoryId] = useState<string | null>(atc.user_story_id);
  const [acIds, setAcIds] = useState<string[]>(initialAcIds);

  const [stepsMd, setStepsMd] = useState(() => stepsToMarkdown(initialSteps));
  const [assertionsYaml, setAssertionsYaml] = useState(() => assertionsToYaml(initialAssertions));

  // BK-571 — archiving leaves the editor, so the confirmation warns about edits
  // that would go with it. Compared against what was loaded.
  const hasUnsavedEdits = useMemo(() => (
    title !== atc.title
    || layer !== atc.layer
    || technique !== atc.technique
    || priority !== atc.priority
    || tags.join('\u0000') !== atc.tags.join('\u0000')
    || [...acIds].sort().join() !== [...initialAcIds].sort().join()
    || stepsMd !== stepsToMarkdown(initialSteps)
    || assertionsYaml !== assertionsToYaml(initialAssertions)
  ), [title, layer, technique, priority, tags, acIds, stepsMd, assertionsYaml, atc, initialAcIds, initialSteps, initialAssertions]);

  const isAnchored = !!storyId && acIds.length >= 1;
  // BK-145 — reuse the BK-18/19 title bounds (3-200 chars) the create flow
  // (NewAtcEditor) and the headless API already enforce, so the edit path
  // stops silently accepting a 1-2 char title.
  const canSave = isAnchored && titleValid(title) && !isPending;
  const saveBlockedReason = !storyId
    ? 'Pick a User Story to enable Save'
    : acIds.length === 0
      ? 'Bind at least one Acceptance Criterion to enable Save'
      : !titleValid(title)
          ? TITLE_MESSAGE
          : 'Add a title to enable Save';
  const saveInFlight = useRef(false);

  const selectedStory = useMemo(
    () => stories.find(s => s.id === storyId) ?? null,
    [stories, storyId],
  );
  const selectedAcs = useMemo(() => {
    const all = storyId ? storyAcs[storyId] ?? [] : [];
    return all.filter(ac => acIds.includes(ac.id));
  }, [storyId, storyAcs, acIds]);
  const moduleSegments = useMemo(() => modulePath.split('/'), [modulePath]);

  const addTag = () => {
    const t = tagInput.trim().toLowerCase();
    if (tagCapReached(tags)) {
      setTagError(TAG_CAP_MESSAGE);
      return;
    }
    if (!canAddTag(tags, t)) {
      setTagInput('');
      return;
    }
    setTags([...tags, t]);
    setTagInput('');
    if (tagError) { setTagError(null); }
  };

  const removeTag = (t: string) => setTags(tags.filter(x => x !== t));

  const handleSave = () => {
    if (!canSave || !storyId || saveInFlight.current) { return; }
    saveInFlight.current = true;
    startTransition(async () => {
      try {
        const result = await onSave({
          atcId: atc.id,
          projectSlug,
          title: title.trim(),
          layer,
          technique,
          priority,
          tags,
          userStoryId: storyId,
          stepsMarkdown: stepsMd,
          assertionsYaml,
          acIds,
        });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        // BK-21 — confirm how many Tests the edit propagated to.
        toast.success(atcSaveConfirmation(result.affectedTestCount, result.archivedTestCount ?? 0));
        router.refresh();
      }
      catch {
        toast.error('Could not save the ATC. Your edits are kept, try again.');
      }
      finally {
        saveInFlight.current = false;
      }
    });
  };

  const { isMac } = useSaveShortcut(() => {
    if (saveInFlight.current || isPending) { return; }
    if (!isAnchored || !titleValid(title)) {
      toast.error(saveBlockedReason);
      return;
    }
    handleSave();
  });
  const [saveKeyMod, saveKeyLetter] = saveShortcutKeys(isMac);

  // BK-185 — the explorer's right-click context menu already offered a
  // one-click Duplicate (BK-23), but the detail view itself — where a user
  // is already looking at the ATC they want to copy — had no entry point at
  // all. Mirrors the explorer's handler: same shared `duplicateAtc` client
  // call, same toast + redirect-to-new-ATC contract.
  const handleDuplicate = () => {
    if (isDuplicating) { return; }
    setIsDuplicating(true);
    void (async () => {
      const result = await duplicateAtc(atc.id);
      if (!result.ok) {
        toast.error(result.errorMessage);
        setIsDuplicating(false);
        return;
      }
      toast.success('ATC duplicated');
      if (result.atcId) {
        router.push(`/projects/${projectSlug}/atcs/${result.atcId}`);
      }
      else {
        router.refresh();
      }
      setIsDuplicating(false);
    })();
  };

  // BK-1557 — the header identity is the short ATC code (`atc-20409822`),
  // the same code the explorer tab and the ATC tables show; the raw UUID
  // wrapped across two lines. The full id stays in the tooltip.
  const atcCode = shortSlug(atc.slug);
  const breadcrumbItems = useMemo(
    () => [...modulePath.split('/'), atcCode],
    [modulePath, atcCode],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface-0">
      {/* topbar */}
      <div className="flex h-10 flex-shrink-0 items-center justify-between gap-3 border-b border-stroke-1 bg-surface-1 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href={`/projects/${projectSlug}`}
            className="inline-flex size-7 items-center justify-center rounded-2 border border-stroke-2 bg-surface-2 text-fg-2 hover:border-stroke-3 hover:bg-surface-3 hover:text-fg-0"
          >
            <ChevronLeft size={13} />
          </Link>
          <span
            data-testid="atc-editor-code"
            title={`${atc.slug} · ${atc.id}`}
            className="flex-shrink-0 whitespace-nowrap font-mono text-xs font-semibold text-fg-0"
          >
            {atcCode}
          </span>
          <span className="dot flex-shrink-0" data-status={atc.status} role="img" aria-label={latestResultName(atc.status)} title={latestResultName(atc.status)} />
          <span className="min-w-0 truncate whitespace-nowrap text-sm text-fg-2" title={module ? `editing in ${module.name}` : undefined}>
            {module ? `editing in ${module.name}` : 'editing'}
          </span>
          <span className="ml-2 hidden min-w-0 truncate whitespace-nowrap text-xs text-fg-3 lg:inline" title={breadcrumbItems.join(' / ')}>
            ·
            {' '}
            {breadcrumbItems.join(' / ')}
          </span>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            className="hidden sm:inline-flex"
            onClick={() => router.push(`/projects/${projectSlug}`)}
          >
            Cancel
          </Button>
          {canCreate && (
            <Button
              size="sm"
              variant="default"
              onClick={handleDuplicate}
              disabled={isDuplicating}
              title="Duplicate this ATC with its steps and assertions"
              aria-label="Duplicate this ATC"
            >
              <Files size={11} />
              <span className="hidden sm:inline">{isDuplicating ? 'Duplicating…' : 'Duplicate'}</span>
            </Button>
          )}
          {canCreate && (
            <Button
              size="sm"
              variant="default"
              data-testid="atc-editor-archive"
              onClick={() => setArchiving(true)}
              title="Archive this ATC. It stays restorable from the ATC Library."
              aria-label="Archive this ATC"
            >
              <Archive size={11} />
              <span className="hidden sm:inline">Archive</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            onClick={handleSave}
            disabled={!canSave}
            aria-keyshortcuts={isMac ? 'Meta+S' : 'Control+S'}
            title={!canSave ? saveBlockedReason : `Save ATC (${saveShortcutHint(isMac)})`}
            className={cn(
              !canSave && 'cursor-not-allowed',
            )}
          >
            <Save size={11} />
            {isPending ? 'Saving…' : 'Save ATC'}
            <span className="kbd" aria-hidden="true">{saveKeyMod}</span>
            <span className="kbd" aria-hidden="true">{saveKeyLetter}</span>
          </Button>
        </div>
      </div>

      {/* main grid: compose / anchoring */}
      {/* BK-1557 — below `lg` the live preview stacks under the compose column
          and the whole body scrolls; the 360px side pane needs desktop width. */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[1fr_360px] lg:overflow-hidden">
        {/* compose column */}
        <div className="flex flex-col border-b border-stroke-1 lg:overflow-auto lg:border-b-0 lg:border-r">
          <div className="flex flex-col gap-4 p-6">
            <header>
              <label className="block">
                <span className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Title
                  <span className="ml-1 font-normal text-fg-3">required</span>
                </span>
                <Input
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="A single observable behaviour — start with a verb"
                  className="h-10 text-md font-semibold"
                />
                {title.trim().length > 0 && !titleValid(title) && (
                  <p className="mt-1 text-xs text-signal-fail" data-testid="atc-title-error">
                    {TITLE_MESSAGE}
                  </p>
                )}
              </label>
            </header>

            {/* Attribute row. BK-399 slots Technique + Priority in beside the
                existing Module box and Layer segmented control (master-design-plan
                §5 D41). The container moved from a two-column grid to a wrapping
                flex row so four attributes degrade by wrapping instead of
                overflowing at a narrow viewport — same `gap-3`, same order of
                appearance for the two that were already here. */}
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1">
                <span className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Module
                </span>
                <div className="inline-flex h-8 items-center gap-2 rounded-2 border border-stroke-2 bg-surface-2 px-2.5 font-mono text-sm text-fg-1">
                  {modulePath}
                </div>
              </div>
              <div>
                <span className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Technique
                </span>
                <Select
                  data-testid="atc-technique-select"
                  value={technique ?? ''}
                  onChange={e => setTechnique((e.target.value || null) as AtcTechnique | null)}
                  className="min-w-[220px]"
                >
                  {/* First option === the unset display AND the clear-to-unset
                      affordance (PO ruling Q2 + Q6). `value=""` maps to NULL. */}
                  <option value="">{ATC_UNSPECIFIED_LABEL}</option>
                  {ATC_TECHNIQUES.map(t => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </Select>
              </div>
              <div>
                <span className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Priority
                </span>
                <Select
                  data-testid="atc-priority-select"
                  value={priority ?? ''}
                  onChange={e => setPriority((e.target.value || null) as AtcPriority | null)}
                >
                  <option value="">{ATC_UNSPECIFIED_LABEL}</option>
                  {ATC_PRIORITIES.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </Select>
              </div>
              <div>
                <span className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Layer
                </span>
                <div className="inline-flex items-center gap-0.5 rounded-2 border border-stroke-2 bg-surface-2 p-0.5">
                  {LAYERS.map(l => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setLayer(l)}
                      className={cn(
                        'inline-flex h-7 items-center gap-1.5 rounded-1 px-2.5 text-xs transition-colors',
                        layer === l
                          ? 'bg-surface-4 text-fg-0'
                          : 'text-fg-2 hover:text-fg-0',
                      )}
                    >
                      <span
                        className="inline-block size-1.5 rounded-full"
                        style={{
                          background:
                            l === 'UI'
                              ? 'var(--layer-ui)'
                              : l === 'API'
                                ? 'var(--layer-api)'
                                : 'var(--layer-unit)',
                        }}
                      />
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <section>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Anchoring
                  <span className="ml-1 font-normal text-fg-3">required</span>
                </span>
                <span className={cn(
                  'font-mono text-xs',
                  isAnchored ? 'text-signal-pass' : 'text-accent',
                )}
                >
                  Moat:
                  {' '}
                  {isAnchored ? 'ENFORCED' : 'BLOCKED'}
                </span>
              </div>
              <div className="rounded-3 border border-stroke-2 bg-surface-2 p-3">
                <AnchoringPanel
                  embedded
                  lockStory
                  stories={stories}
                  storyAcs={storyAcs}
                  selectedStoryId={storyId}
                  selectedAcIds={acIds}
                  onSelectStory={(id) => {
                    setStoryId(id);
                    setAcIds([]);
                  }}
                  onToggleAc={(id) => {
                    setAcIds(prev =>
                      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id],
                    );
                  }}
                />
              </div>
            </section>

            <section>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Steps
                </span>
                <span className="text-xs text-fg-3">
                  markdown · one step per numbered line
                </span>
              </div>
              <AuthoringFormatHint kind="steps" />
              <StepEditor
                language="markdown"
                value={stepsMd}
                onChange={setStepsMd}
                height={300}
              />
            </section>

            <section>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Assertions
                </span>
                <span className="text-xs text-fg-3">
                  YAML list · checked by every executor
                </span>
              </div>
              <AuthoringFormatHint kind="assertions" />
              <StepEditor
                language="yaml"
                value={assertionsYaml}
                onChange={setAssertionsYaml}
                height={180}
              />
            </section>

            <section>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-fg-2">
                  Tags
                </span>
                <span className="text-xs text-fg-3">press Enter to add · max 10</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 rounded-3 border border-stroke-2 bg-surface-2 p-2">
                {tags.map(t => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-1 border border-stroke-1 bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-fg-1"
                  >
                    {t}
                    <button
                      type="button"
                      onClick={() => removeTag(t)}
                      className="text-fg-3 hover:text-fg-0"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  value={tagInput}
                  onChange={e => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  disabled={tagCapReached(tags)}
                  placeholder={tags.length ? '' : 'regression, smoke, P1…'}
                  className="min-w-[120px] flex-1 bg-transparent font-mono text-xs text-fg-0 outline-none placeholder:text-fg-4 disabled:cursor-not-allowed disabled:placeholder:text-fg-4"
                />
              </div>
              {tagError && (
                <p className="mt-1 text-xs text-signal-fail" data-testid="atc-tag-error">
                  {tagError}
                </p>
              )}
            </section>
          </div>
        </div>

        {/* live preview column */}
        <AtcPreview
          id={atc.id}
          status={atc.status}
          layer={layer}
          technique={technique}
          priority={priority}
          breadcrumb={moduleSegments}
          title={title}
          story={selectedStory}
          acs={selectedAcs}
          stepsMd={stepsMd}
          assertionsYaml={assertionsYaml}
          tags={tags}
        />
      </div>
      {archiving && (
        <ArchiveAtcOverlay
          atc={{ id: atc.id, title: atc.title }}
          hasUnsavedEdits={hasUnsavedEdits}
          onCancel={() => setArchiving(false)}
          onArchived={() => {
            setArchiving(false);
            router.push(`/projects/${projectSlug}`);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
