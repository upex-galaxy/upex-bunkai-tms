'use client';

import type { ArchiveInfo, Atc, AtcStatus, ModuleTreeNode, UserStoryWithChildren } from '@lib/types';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@components/ui/button';
import { latestResultName, rollupResultName } from '@lib/atcs/status-label';
import { archiveLine } from '@lib/modules/restore-copy';
import { traceabilityHref } from '@lib/traceability/story-picker';
import { cn, shortSlug } from '@lib/utils';
import { Archive, ArchiveRestore, ArrowRight, ArrowUpRight, ChevronDown, ChevronRight, Copy, FilePlus, Files, FileText, FlaskConical, FolderClosed, FolderInput, FolderOpen, GitBranch, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

// Explorer status filter (BK-9). `all` shows everything; the others narrow the
// visible ATC rows to a single status. `unrun` maps to the `unrun` AtcStatus.
type ExplorerFilter = 'all' | 'fail' | 'blocked' | 'unrun';

const FILTERS: { key: ExplorerFilter, label: string }[] = [
  { key: 'all', label: 'all' },
  { key: 'fail', label: 'fail' },
  { key: 'blocked', label: 'blocked' },
  { key: 'unrun', label: 'unrun' },
];

// Right-click context-menu target (BK-10). One union member per row kind so the
// menu can render the right verbs and wire to the matching callback.
type CtxTarget
  = | { kind: 'module', node: ModuleTreeNode }
    | { kind: 'story', story: UserStoryWithChildren }
    | { kind: 'atc', atc: Atc };

interface CtxState {
  x: number
  y: number
  target: CtxTarget
  returnFocus: HTMLElement | null
}

type OpenCtx = (e: React.MouseEvent, target: CtxTarget) => void;

interface SidebarProps {
  projectSlug: string
  projectName: string
  tree: ModuleTreeNode[]
  selectedAtcId?: string | null
  // Id of the currently selected module row, used to drive the breadcrumb and
  // highlight the active node. Optional so non-explorer callers stay unaffected.
  selectedModuleId?: string | null
  // True when the caller may create modules (workspace role >= member). When
  // false the create affordances are hidden. The API is the authority; this is
  // only a UX hint.
  canCreate?: boolean
  // Opens the create form at the project root (no parent).
  onNewModule?: () => void
  // Opens the create form with the given node as parent.
  onAddSubModule?: (node: ModuleTreeNode) => void
  // Opens the rename form for the given node.
  onRenameModule?: (node: ModuleTreeNode) => void
  // Opens the move dialog for the given node.
  onMoveModule?: (node: ModuleTreeNode) => void
  // Opens the delete confirmation for the given node.
  onDeleteModule?: (node: ModuleTreeNode) => void
  // Opens the new-user-story form anchored to the given module.
  onNewUserStory?: (node: ModuleTreeNode) => void
  // Opens the edit form for a user story.
  onEditUserStory?: (story: UserStoryWithChildren) => void
  onMoveUserStory?: (story: UserStoryWithChildren) => void
  // Opens the remove confirmation for a user story.
  onDeleteUserStory?: (story: UserStoryWithChildren) => void
  // Opens the acceptance-criteria management panel for a user story (BK-15).
  onManageCriteria?: (story: UserStoryWithChildren) => void
  // Fires when a module row is clicked. Optional (default no-op) so existing
  // callers that don't track selection keep working unchanged.
  onSelect?: (moduleId: string) => void
  // When provided, a plain click on an ATC opens it in the Tree workbench's
  // in-pane tab instead of navigating to the full editor.
  onOpenAtc?: (atc: Atc) => void
  // Duplicates an ATC from its context menu (BK-23). One click → deep-copy with
  // the default `(copy)` title → navigate to the new ATC editor.
  onDuplicateAtc?: (atc: Atc) => void
  onDuplicateModule?: (node: ModuleTreeNode) => void
  // Archives an ATC from its context menu (BK-571), next to Duplicate. The
  // caller owns the confirmation dialog.
  onArchiveAtc?: (atc: Atc) => void
  // BK-601 — the archived opt-in. Absent toggle: the control does not render.
  includeArchived?: boolean
  onToggleIncludeArchived?: () => void
  // Loading, error and "nothing archived" states of the opt-in, owned by the caller.
  archivedNotice?: ReactNode
  // Opens the restore confirmation for an archived Module.
  onRestoreModule?: (node: ModuleTreeNode) => void
  onRestoreUserStory?: (story: UserStoryWithChildren) => void
  // Replaces the "ask a member" line when nobody can add a module (a read-only project).
  emptyHint?: ReactNode
  reveal?: ExplorerReveal | null
}

export interface ExplorerReveal {
  storyId: string
  moduleIds: readonly string[]
}

export function Sidebar({
  projectSlug,
  projectName,
  tree,
  selectedAtcId,
  selectedModuleId,
  canCreate = false,
  onNewModule,
  onAddSubModule,
  onRenameModule,
  onMoveModule,
  onDeleteModule,
  onNewUserStory,
  onEditUserStory,
  onMoveUserStory,
  onDeleteUserStory,
  onManageCriteria,
  onSelect,
  onOpenAtc,
  onDuplicateAtc,
  onDuplicateModule,
  onArchiveAtc,
  includeArchived = false,
  onToggleIncludeArchived,
  archivedNotice,
  onRestoreModule,
  onRestoreUserStory,
  emptyHint,
  reveal = null,
}: SidebarProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<ExplorerFilter>('all');
  const [ctx, setCtx] = useState<CtxState | null>(null);

  // Status counts across the whole tree drive the filter-chip badges. Computed
  // from the full tree (not the filtered view) so the numbers stay stable.
  const counts = useMemo(() => countByStatus(tree), [tree]);

  const openCtx: OpenCtx = (e, target) => {
    e.preventDefault();
    const focused = document.activeElement;
    setCtx({ x: e.clientX, y: e.clientY, target, returnFocus: focused instanceof HTMLElement ? focused : null });
  };

  const closeCtx = () => {
    const returnFocus = ctx?.returnFocus;
    setCtx(null);
    if (returnFocus?.isConnected) { returnFocus.focus({ preventScroll: true }); }
  };

  return (
    <aside className="flex h-full w-full flex-col overflow-hidden bg-surface-1">
      <div className="flex h-10 flex-shrink-0 items-center justify-between border-b border-stroke-1 px-3">
        <span className="font-mono text-xs font-semibold uppercase tracking-widest text-fg-3">
          Explorer
        </span>
        {canCreate && onNewModule
          ? (
              <button
                type="button"
                data-testid="module-new-root"
                onClick={onNewModule}
                title="Create a new module"
                className="inline-flex h-5 items-center gap-1 rounded-1 px-1.5 text-xs font-medium text-fg-2 hover:bg-surface-2 hover:text-fg-0"
              >
                <Plus size={12} />
                New module
              </button>
            )
          : <span className="text-xs text-fg-3">{projectName}</span>}
      </div>
      {/* Status filter chips (BK-9). Hidden when the project has no ATCs yet so
          an empty project doesn't show four zero-count chips. The archived opt-in
          (BK-601) stays: an empty tree may be one whose Modules are all archived. */}
      {(counts.all > 0 || onToggleIncludeArchived) && (
        <div
          data-testid="explorer-filters"
          className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-b border-stroke-1 px-2.5 py-2"
        >
          {counts.all > 0 && FILTERS.map(f => (
            <button
              key={f.key}
              type="button"
              data-testid={`explorer-filter-${f.key}`}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cn(
                'inline-flex items-center rounded-1 border px-1.5 py-0.5 text-2xs font-medium transition-colors',
                filter === f.key
                  ? 'border-stroke-3 bg-surface-3 text-fg-0'
                  : 'border-stroke-1 text-fg-2 hover:border-stroke-2 hover:text-fg-1',
              )}
            >
              {f.label}
              <span className="ml-1 font-mono text-fg-4">{counts[f.key]}</span>
            </button>
          ))}
          {onToggleIncludeArchived && (
            <button
              type="button"
              data-testid="explorer-include-archived"
              aria-pressed={includeArchived}
              onClick={onToggleIncludeArchived}
              title={includeArchived ? 'Hide archived rows' : 'Show archived rows'}
              className={cn(
                'ml-auto inline-flex items-center gap-1 rounded-1 border px-1.5 py-0.5 text-2xs font-medium transition-colors',
                includeArchived
                  ? 'border-stroke-3 bg-surface-3 text-fg-0'
                  : 'border-stroke-1 text-fg-2 hover:border-stroke-2 hover:text-fg-1',
              )}
            >
              <Archive size={10} aria-hidden />
              archived
            </button>
          )}
        </div>
      )}
      {archivedNotice}
      <nav className="flex-1 overflow-auto py-1.5">
        {tree.length === 0
          ? (
              <div
                data-testid="modules-empty-state"
                className="flex flex-col items-center gap-2 px-4 py-8 text-center"
              >
                <FolderClosed size={20} className="text-fg-4" />
                <p className="text-sm text-fg-3">No modules yet</p>
                {canCreate && onNewModule
                  ? (
                      <Button
                        type="button"
                        data-testid="module-empty-cta"
                        onClick={onNewModule}
                        className="mt-1"
                      >
                        <Plus size={13} />
                        Create your first module
                      </Button>
                    )
                  : (emptyHint ?? <p className="text-xs text-fg-4">Ask a workspace member to add one.</p>)}
              </div>
            )
          : tree.map(node => (
              <ModuleNode
                key={node.id}
                node={node}
                depth={0}
                projectSlug={projectSlug}
                selectedAtcId={selectedAtcId}
                selectedModuleId={selectedModuleId}
                canCreate={canCreate}
                filter={filter}
                onAddSubModule={onAddSubModule}
                onRenameModule={onRenameModule}
                onMoveModule={onMoveModule}
                onDeleteModule={onDeleteModule}
                onNewUserStory={onNewUserStory}
                onEditUserStory={onEditUserStory}
                onDeleteUserStory={onDeleteUserStory}
                onManageCriteria={onManageCriteria}
                onSelect={onSelect}
                onContextMenu={openCtx}
                onOpenAtc={onOpenAtc}
                onRestoreModule={onRestoreModule}
                onRestoreUserStory={onRestoreUserStory}
                reveal={reveal}
              />
            ))}
      </nav>
      {ctx && (
        <ExplorerContextMenu
          state={ctx}
          projectSlug={projectSlug}
          canCreate={canCreate}
          onClose={closeCtx}
          onChosen={() => setCtx(null)}
          router={router}
          onSelect={onSelect}
          onAddSubModule={onAddSubModule}
          onRenameModule={onRenameModule}
          onMoveModule={onMoveModule}
          onDeleteModule={onDeleteModule}
          onNewUserStory={onNewUserStory}
          onEditUserStory={onEditUserStory}
          onMoveUserStory={onMoveUserStory}
          onDeleteUserStory={onDeleteUserStory}
          onManageCriteria={onManageCriteria}
          onDuplicateAtc={onDuplicateAtc}
          onDuplicateModule={onDuplicateModule}
          onArchiveAtc={onArchiveAtc}
          onRestoreModule={onRestoreModule}
          onRestoreUserStory={onRestoreUserStory}
        />
      )}
    </aside>
  );
}

interface ModuleNodeProps {
  node: ModuleTreeNode
  depth: number
  projectSlug: string
  selectedAtcId?: string | null
  selectedModuleId?: string | null
  canCreate?: boolean
  filter: ExplorerFilter
  onAddSubModule?: (node: ModuleTreeNode) => void
  onRenameModule?: (node: ModuleTreeNode) => void
  onMoveModule?: (node: ModuleTreeNode) => void
  onDeleteModule?: (node: ModuleTreeNode) => void
  onNewUserStory?: (node: ModuleTreeNode) => void
  onEditUserStory?: (story: UserStoryWithChildren) => void
  onDeleteUserStory?: (story: UserStoryWithChildren) => void
  onManageCriteria?: (story: UserStoryWithChildren) => void
  onSelect?: (moduleId: string) => void
  onContextMenu: OpenCtx
  onOpenAtc?: (atc: Atc) => void
  onRestoreModule?: (node: ModuleTreeNode) => void
  onRestoreUserStory?: (story: UserStoryWithChildren) => void
  reveal: ExplorerReveal | null
}

// BK-601 — the marker every archived row carries (BK-571's badge), never color alone.
function ArchivedBadge({ testId }: { testId: string }) {
  return <span className="status-chip shrink-0" data-status="skipped" data-testid={testId}>Archived</span>;
}

// When, and who or what when that is known: `archiveLine`.
function ArchivedMeta({ info, indent, testId }: { info: ArchiveInfo | null | undefined, indent: number, testId: string }) {
  if (!info) { return null; }
  const line = archiveLine(info);
  return (
    <div
      data-testid={testId}
      title={line}
      className="truncate pb-0.5 text-2xs text-fg-3"
      style={{ paddingLeft: indent, paddingRight: 8 }}
    >
      {line}
    </div>
  );
}

function ModuleNode({
  node,
  depth,
  projectSlug,
  selectedAtcId,
  selectedModuleId,
  canCreate = false,
  filter,
  onAddSubModule,
  onRenameModule,
  onMoveModule,
  onDeleteModule,
  onNewUserStory,
  onEditUserStory,
  onDeleteUserStory,
  onManageCriteria,
  onSelect,
  onContextMenu,
  onOpenAtc,
  onRestoreModule,
  onRestoreUserStory,
  reveal,
}: ModuleNodeProps) {
  const archived = node.archived_at !== null;
  const hasChildren
    = node.children.length > 0 || node.user_stories.length > 0 || node.atcs.length > 0;
  const revealed = reveal !== null && reveal.moduleIds.includes(node.id);
  const [open, setOpen] = useState(depth < 2 || revealed);
  useEffect(() => {
    if (revealed) { setOpen(true); }
  }, [revealed]);
  const indent = 8 + depth * 12;
  const selected = node.id === selectedModuleId;
  const moduleRollup = rollupStatus(moduleStatuses(node));
  // ATCs that belong to a user story in this module are rendered nested under
  // that story (StoryNode). Only render genuinely module-level / orphan ATCs
  // flat here, so a story-linked ATC isn't drawn twice.
  const storyIds = new Set(node.user_stories.map(s => s.id));
  const visibleAtcs = node.atcs.filter(
    atc => !storyIds.has(atc.user_story_id) && atcMatches(atc, filter),
  );

  return (
    <div>
      <div
        onContextMenu={e => onContextMenu(e, { kind: 'module', node })}
        className={cn(
          'group relative flex h-6 w-full items-center hover:bg-surface-2',
          selected && 'bg-surface-2',
        )}
      >
        <button
          type="button"
          data-testid={`module-toggle-${node.id}`}
          onClick={() => setOpen(o => !o)}
          disabled={!hasChildren}
          aria-label={hasChildren ? (open ? 'Collapse module' : 'Expand module') : undefined}
          aria-expanded={hasChildren ? open : undefined}
          className="inline-flex h-6 w-4 flex-shrink-0 items-center justify-center disabled:cursor-default"
          style={{ marginLeft: indent }}
        >
          {hasChildren
            ? open
              ? <ChevronDown size={10} className="text-fg-3" />
              : <ChevronRight size={10} className="text-fg-3" />
            : null}
        </button>
        <button
          type="button"
          data-testid={`module-row-${node.id}`}
          aria-current={selected ? 'true' : undefined}
          onClick={() => {
            onSelect?.(node.id);
            setOpen(true);
          }}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-sm text-fg-1"
          style={{ paddingRight: 8 }}
        >
          {open
            ? <FolderOpen size={12} className="text-fg-2" />
            : <FolderClosed size={12} className="text-fg-2" />}
          <span className={cn('truncate font-semibold', archived ? 'text-fg-3' : 'text-fg-0')}>{node.name}</span>
          {archived
            ? <span className="ml-auto flex"><ArchivedBadge testId={`module-archived-${node.id}`} /></span>
            : (
                <>
                  {moduleRollup && <span className="dot ml-auto shrink-0" data-status={moduleRollup} role="img" aria-label={rollupResultName(moduleRollup)} title={rollupResultName(moduleRollup)} />}
                  <span className={cn('font-mono text-xs text-fg-4', !moduleRollup && 'ml-auto')}>{countAtcs(node)}</span>
                </>
              )}
        </button>
        {archived && canCreate && onRestoreModule && (
          <div className="absolute right-1 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
            <button
              type="button"
              data-testid={`module-restore-${node.id}`}
              onClick={() => onRestoreModule(node)}
              title="Restore module"
              aria-label={`Restore ${node.name}`}
              className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
            >
              <ArchiveRestore size={11} aria-hidden />
            </button>
          </div>
        )}
        {!archived && canCreate && (onAddSubModule || onRenameModule || onMoveModule || onDeleteModule) && (
          <div className="absolute right-1 hidden items-center gap-0.5 group-hover:flex">
            {onAddSubModule && (
              <button
                type="button"
                data-testid={`module-add-sub-${node.id}`}
                onClick={() => onAddSubModule(node)}
                title="Add sub-module"
                aria-label="Add sub-module"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <Plus size={11} />
              </button>
            )}
            {onNewUserStory && (
              <button
                type="button"
                data-testid={`module-new-story-${node.id}`}
                onClick={() => onNewUserStory(node)}
                title="New user story"
                aria-label="New user story"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <FilePlus size={11} />
              </button>
            )}
            {onMoveModule && (
              <button
                type="button"
                data-testid={`module-move-${node.id}`}
                onClick={() => onMoveModule(node)}
                title="Move module"
                aria-label="Move module"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <FolderInput size={11} />
              </button>
            )}
            {onRenameModule && (
              <button
                type="button"
                data-testid={`module-rename-${node.id}`}
                onClick={() => onRenameModule(node)}
                title="Rename module"
                aria-label="Rename module"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <Pencil size={11} />
              </button>
            )}
            {onDeleteModule && (
              <button
                type="button"
                data-testid={`module-delete-${node.id}`}
                onClick={() => onDeleteModule(node)}
                title="Delete module"
                aria-label="Delete module"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-signal-fail"
              >
                <Trash2 size={11} />
              </button>
            )}
          </div>
        )}
      </div>
      {archived && <ArchivedMeta info={node.archive} indent={indent + 16} testId={`module-archive-info-${node.id}`} />}
      {open && (
        <div>
          {node.children.map(child => (
            <ModuleNode
              key={child.id}
              node={child}
              depth={depth + 1}
              projectSlug={projectSlug}
              selectedAtcId={selectedAtcId}
              selectedModuleId={selectedModuleId}
              canCreate={canCreate}
              filter={filter}
              onAddSubModule={onAddSubModule}
              onRenameModule={onRenameModule}
              onMoveModule={onMoveModule}
              onDeleteModule={onDeleteModule}
              onNewUserStory={onNewUserStory}
              onEditUserStory={onEditUserStory}
              onDeleteUserStory={onDeleteUserStory}
              onManageCriteria={onManageCriteria}
              onSelect={onSelect}
              onContextMenu={onContextMenu}
              onOpenAtc={onOpenAtc}
              onRestoreModule={onRestoreModule}
              onRestoreUserStory={onRestoreUserStory}
              reveal={reveal}
            />
          ))}
          {node.user_stories.map(story => (
            <StoryNode
              key={story.id}
              story={story}
              indent={indent + 12}
              projectSlug={projectSlug}
              canCreate={canCreate}
              filter={filter}
              selectedAtcId={selectedAtcId}
              onEditUserStory={onEditUserStory}
              onDeleteUserStory={onDeleteUserStory}
              onManageCriteria={onManageCriteria}
              onContextMenu={onContextMenu}
              onOpenAtc={onOpenAtc}
              onRestoreUserStory={onRestoreUserStory}
              reveal={reveal}
            />
          ))}
          {visibleAtcs.map(atc => (
            <AtcLink
              key={atc.id}
              atc={atc}
              indent={indent + 18}
              projectSlug={projectSlug}
              selected={atc.id === selectedAtcId}
              onContextMenu={onContextMenu}
              onOpenAtc={onOpenAtc}
            />
          ))}
          {node.children.length === 0
            && node.user_stories.length === 0
            && node.atcs.length === 0 && (
            <div
              className="flex h-5 items-center text-xs italic text-fg-4"
              style={{ paddingLeft: indent + 30, paddingRight: 8 }}
            >
              No stories yet
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// A user story renders as an accordion: the AC + ATC children stay collapsed
// until the row is toggled, so a module with many stories doesn't explode into
// a 200-line flat list. ATCs linked to the story nest here (not flat under the
// module). Clicking an AC opens the criteria panel; hover exposes a Create-ATC
// shortcut anchored to this story.
function StoryNode({
  story,
  indent,
  projectSlug,
  canCreate,
  filter,
  selectedAtcId,
  onEditUserStory,
  onDeleteUserStory,
  onManageCriteria,
  onContextMenu,
  onOpenAtc,
  onRestoreUserStory,
  reveal,
}: {
  story: UserStoryWithChildren
  indent: number
  projectSlug: string
  canCreate: boolean
  filter: ExplorerFilter
  selectedAtcId?: string | null
  onEditUserStory?: (story: UserStoryWithChildren) => void
  onDeleteUserStory?: (story: UserStoryWithChildren) => void
  onManageCriteria?: (story: UserStoryWithChildren) => void
  onContextMenu: OpenCtx
  onOpenAtc?: (atc: Atc) => void
  onRestoreUserStory?: (story: UserStoryWithChildren) => void
  reveal: ExplorerReveal | null
}) {
  const revealed = reveal !== null && reveal.storyId === story.id;
  const [open, setOpen] = useState(revealed);
  useEffect(() => {
    if (revealed) { setOpen(true); }
  }, [revealed]);
  const acs = story.acceptance_criteria;
  const storyAtcs = story.atcs.filter(atc => atcMatches(atc, filter));
  const storyRollup = rollupStatus(story.atcs.filter(isLiveAtc).map(a => a.status));
  const archived = story.archived_at !== null;
  const hasChildren = acs.length > 0 || story.atcs.length > 0;
  const newAtcHref = `/projects/${projectSlug}/atcs/new?story=${story.id}`;

  return (
    <div>
      <div
        onContextMenu={e => onContextMenu(e, { kind: 'story', story })}
        className="group relative flex h-6 items-center hover:bg-surface-2"
        style={{ paddingLeft: indent, paddingRight: 8 }}
      >
        <button
          type="button"
          data-testid={`story-toggle-${story.id}`}
          onClick={() => setOpen(o => !o)}
          disabled={!hasChildren}
          aria-label={hasChildren ? (open ? 'Collapse story' : 'Expand story') : undefined}
          aria-expanded={hasChildren ? open : undefined}
          className="inline-flex h-6 w-4 flex-shrink-0 items-center justify-center disabled:cursor-default"
        >
          {hasChildren
            ? open
              ? <ChevronDown size={10} className="text-fg-3" />
              : <ChevronRight size={10} className="text-fg-3" />
            : null}
        </button>
        <button
          type="button"
          data-testid={`story-row-${story.id}`}
          aria-expanded={hasChildren ? open : undefined}
          onClick={() => setOpen(o => !o)}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-sm"
        >
          <FileText size={11} className="shrink-0 text-fg-3" />
          {story.external_id && (
            <span className="shrink-0 whitespace-nowrap font-mono text-xs text-accent">{story.external_id}</span>
          )}
          <span className={cn('min-w-0 flex-1 truncate', archived ? 'text-fg-3' : 'text-fg-2')}>{story.title}</span>
          {archived && <ArchivedBadge testId={`story-archived-${story.id}`} />}
          {storyRollup && <span className="dot shrink-0" data-status={storyRollup} role="img" aria-label={rollupResultName(storyRollup)} title={rollupResultName(storyRollup)} />}
          {story.status === 'ready_to_test' && (
            <span
              data-testid={`story-status-${story.id}`}
              className="shrink-0 rounded-1 bg-accent-soft px-1 font-mono text-[10px] font-semibold text-accent"
            >
              ready
            </span>
          )}
        </button>
        {archived && canCreate && onRestoreUserStory && (
          <div className="absolute right-1 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
            <button
              type="button"
              data-testid={`story-restore-${story.id}`}
              onClick={() => onRestoreUserStory(story)}
              title="Restore story"
              aria-label={`Restore ${story.title}`}
              className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
            >
              <ArchiveRestore size={11} aria-hidden />
            </button>
          </div>
        )}
        {canCreate && !archived && (
          <div className="absolute right-1 hidden items-center gap-0.5 group-hover:flex">
            <Link
              href={newAtcHref}
              data-testid={`story-new-atc-${story.id}`}
              title="Create ATC for this story"
              aria-label="Create ATC for this story"
              className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-accent"
            >
              <FlaskConical size={10} />
            </Link>
            {onManageCriteria && (
              <button
                type="button"
                data-testid={`story-criteria-${story.id}`}
                onClick={() => onManageCriteria(story)}
                title="Manage acceptance criteria"
                aria-label="Manage acceptance criteria"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <ListChecks size={10} />
              </button>
            )}
            {onEditUserStory && (
              <button
                type="button"
                data-testid={`story-edit-${story.id}`}
                onClick={() => onEditUserStory(story)}
                title="Edit story"
                aria-label="Edit story"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-fg-1"
              >
                <Pencil size={10} />
              </button>
            )}
            {onDeleteUserStory && (
              <button
                type="button"
                data-testid={`story-delete-${story.id}`}
                onClick={() => onDeleteUserStory(story)}
                title="Remove story"
                aria-label="Remove story"
                className="flex h-5 w-5 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-signal-fail"
              >
                <Trash2 size={10} />
              </button>
            )}
          </div>
        )}
      </div>
      {archived && <ArchivedMeta info={story.archive} indent={indent + 16} testId={`story-archive-info-${story.id}`} />}
      {open && (
        <div>
          {acs.map(ac => (
            <div key={ac.id}>
              <div
                className="group/ac relative flex h-5 items-center hover:bg-surface-2"
                style={{ paddingLeft: indent + 22, paddingRight: 8 }}
              >
                <button
                  type="button"
                  data-testid={`ac-row-${ac.id}`}
                  onClick={() => onManageCriteria?.(story)}
                  disabled={ac.archived_at !== null}
                  title={ac.archived_at !== null ? undefined : 'View acceptance criteria'}
                  className="flex h-5 min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-fg-3"
                >
                  <ListChecks size={10} className="shrink-0 text-fg-4" />
                  <span className="min-w-0 flex-1 truncate">{ac.title}</span>
                  {ac.archived_at !== null && <ArchivedBadge testId={`ac-archived-${ac.id}`} />}
                </button>
                {canCreate && !archived && ac.archived_at === null && (
                  <Link
                    href={`${newAtcHref}&ac=${ac.id}`}
                    data-testid={`ac-new-atc-${ac.id}`}
                    title="Create ATC from this criterion"
                    aria-label="Create ATC from this criterion"
                    className="absolute right-1 hidden h-4 w-4 items-center justify-center rounded-1 bg-surface-2 text-fg-3 hover:bg-surface-3 hover:text-accent group-hover/ac:flex"
                  >
                    <Plus size={10} />
                  </Link>
                )}
              </div>
              {ac.archived_at !== null && <ArchivedMeta info={ac.archive} indent={indent + 22} testId={`ac-archive-info-${ac.id}`} />}
            </div>
          ))}
          {storyAtcs.map(atc => (
            <AtcLink
              key={atc.id}
              atc={atc}
              indent={indent + 22}
              projectSlug={projectSlug}
              selected={atc.id === selectedAtcId}
              onContextMenu={onContextMenu}
              onOpenAtc={onOpenAtc}
            />
          ))}
          {!hasChildren && (
            <div
              className="flex h-5 items-center text-2xs italic text-fg-4"
              style={{ paddingLeft: indent + 22, paddingRight: 8 }}
            >
              No criteria yet
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AtcLink({
  atc,
  indent,
  projectSlug,
  selected,
  onContextMenu,
  onOpenAtc,
}: {
  atc: Atc
  indent: number
  projectSlug: string
  selected: boolean
  onContextMenu: OpenCtx
  onOpenAtc?: (atc: Atc) => void
}) {
  const archived = !isLiveAtc(atc);
  return (
    <>
      <Link
        href={`/projects/${projectSlug}/atcs/${atc.id}`}
        onContextMenu={e => onContextMenu(e, { kind: 'atc', atc })}
        onClick={(e) => {
        // In the Tree workbench, a plain click opens the ATC in an in-pane tab
        // instead of navigating to the full editor. Modifier/middle clicks keep
        // the native link behaviour (open the editor in a new tab).
          if (onOpenAtc && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
            e.preventDefault();
            onOpenAtc(atc);
          }
        }}
        className={cn(
          'flex h-6 items-center gap-1.5 text-sm transition-colors',
          selected
            ? 'border-l-2 border-accent bg-accent-soft text-fg-0'
            : 'border-l-2 border-transparent text-fg-1 hover:bg-surface-2',
        )}
        style={{ paddingLeft: indent, paddingRight: 8 }}
      >
        {!archived && <span className="dot shrink-0" data-status={atc.status} role="img" aria-label={latestResultName(atc.status)} title={latestResultName(atc.status)} />}
        <span className="shrink-0 font-mono text-xs text-fg-3" title={atc.slug}>{shortSlug(atc.slug)}</span>
        <span className={cn('min-w-0 flex-1 truncate', archived && 'text-fg-3')}>{atc.title}</span>
        {archived
          ? <ArchivedBadge testId={`atc-archived-${atc.id}`} />
          : (
              <span
                className="layer-chip shrink-0"
                data-layer={atc.layer.toLowerCase()}
              >
                {atc.layer}
              </span>
            )}
      </Link>
      {archived && <ArchivedMeta info={atc.archive} indent={indent} testId={`atc-archive-info-${atc.id}`} />}
    </>
  );
}

// ── Context menu (BK-10) ───────────────────────────────────────────
// Custom right-click menu. Deliberately not @radix-ui/react-context-menu —
// that's not in deps and adding it churns package.json/lockfile. Items reuse
// the callbacks already threaded into Sidebar.

interface MenuItem {
  label: string
  icon?: LucideIcon
  shortcut?: string
  onClick?: () => void
  danger?: boolean
  accent?: boolean
}

type MenuEntry = MenuItem | 'divider';

// A bare Enter stays native so it activates the focused entry, not always Open.
function shortcutOf(e: React.KeyboardEvent): string | null {
  const mod = e.metaKey || e.ctrlKey;
  if (e.altKey || e.shiftKey) { return null; }
  if (e.key === 'Enter') { return mod ? '⌘⏎' : null; }
  if (mod) { return /^[cd]$/i.test(e.key) ? `⌘${e.key.toUpperCase()}` : null; }
  if (e.key === 'F2') { return 'F2'; }
  if (e.key === 'Backspace' || e.key === 'Delete') { return '⌫'; }
  return e.key === 'e' || e.key === 'E' ? 'E' : null;
}

function ariaShortcut(glyph: string): string {
  return glyph.replace('⌘', 'Meta+').replace('⏎', 'Enter').replace('⌫', 'Backspace');
}

interface ContextMenuProps {
  state: CtxState
  projectSlug: string
  canCreate: boolean
  onClose: () => void
  onChosen: () => void
  router: ReturnType<typeof useRouter>
  onSelect?: (moduleId: string) => void
  onAddSubModule?: (node: ModuleTreeNode) => void
  onRenameModule?: (node: ModuleTreeNode) => void
  onMoveModule?: (node: ModuleTreeNode) => void
  onDeleteModule?: (node: ModuleTreeNode) => void
  onNewUserStory?: (node: ModuleTreeNode) => void
  onEditUserStory?: (story: UserStoryWithChildren) => void
  onMoveUserStory?: (story: UserStoryWithChildren) => void
  onDeleteUserStory?: (story: UserStoryWithChildren) => void
  onManageCriteria?: (story: UserStoryWithChildren) => void
  onDuplicateAtc?: (atc: Atc) => void
  onDuplicateModule?: (node: ModuleTreeNode) => void
  onArchiveAtc?: (atc: Atc) => void
  onRestoreModule?: (node: ModuleTreeNode) => void
  onRestoreUserStory?: (story: UserStoryWithChildren) => void
}

function ExplorerContextMenu({
  state,
  projectSlug,
  canCreate,
  onClose,
  onChosen,
  router,
  onSelect,
  onAddSubModule,
  onRenameModule,
  onMoveModule,
  onDeleteModule,
  onNewUserStory,
  onEditUserStory,
  onMoveUserStory,
  onDeleteUserStory,
  onManageCriteria,
  onDuplicateAtc,
  onDuplicateModule,
  onArchiveAtc,
  onRestoreModule,
  onRestoreUserStory,
}: ContextMenuProps) {
  // Close on Escape, on scroll, and on resize — a positioned menu shouldn't
  // linger detached from the row it points at.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const menuRef = useRef<HTMLDivElement>(null);
  const enabledItems = () => [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];

  useEffect(() => {
    enabledItems()[0]?.focus({ preventScroll: true });
  }, []);

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      onClose();
      return;
    }
    const chord = shortcutOf(e);
    if (chord) {
      e.preventDefault();
      const hit = menuRef.current?.querySelector<HTMLButtonElement>(`[role="menuitem"][data-shortcut="${chord}"]:not(:disabled)`);
      hit?.click();
      return;
    }
    const items = enabledItems();
    if (items.length === 0) { return; }
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown'
      ? items[(at + 1) % items.length]
      : e.key === 'ArrowUp'
        ? items[(at <= 0 ? items.length : at) - 1]
        : e.key === 'Home'
          ? items[0]
          : e.key === 'End'
            ? items[items.length - 1]
            : null;
    if (!next) { return; }
    e.preventDefault();
    next.focus({ preventScroll: true });
  };

  const copyId = (id: string) => {
    navigator.clipboard?.writeText(id).then(
      () => toast.success('ID copied to clipboard'),
      () => toast.error('Could not copy ID'),
    );
  };

  const { target } = state;
  const { title, kind, entries } = buildMenu();

  function buildMenu(): { title: string, kind: string, entries: MenuEntry[] } {
    if (target.kind === 'module') {
      const node = target.node;
      // BK-601 — an archived Module offers its way back and nothing that edits it.
      if (node.archived_at !== null) {
        return {
          title: node.name,
          kind: 'Archived module',
          entries: [
            ...(canCreate && onRestoreModule
              ? [{ label: 'Restore', icon: ArchiveRestore, onClick: () => onRestoreModule(node) }, 'divider' as const]
              : []),
            { label: 'Copy ID', icon: Copy, shortcut: '⌘C', onClick: () => copyId(node.id) },
          ],
        };
      }
      const entries: MenuEntry[] = [
        { label: 'Open', icon: ArrowRight, shortcut: '⏎', onClick: () => onSelect?.(node.id) },
      ];
      if (canCreate) {
        entries.push(
          'divider',
          ...(onAddSubModule ? [{ label: 'New sub-module', icon: Plus, onClick: () => onAddSubModule(node) }] : []),
          ...(onNewUserStory ? [{ label: 'New user story', icon: FilePlus, onClick: () => onNewUserStory(node) }] : []),
          'divider',
          ...(onRenameModule ? [{ label: 'Rename', icon: Pencil, shortcut: 'F2', onClick: () => onRenameModule(node) }] : []),
          ...(onMoveModule ? [{ label: 'Move', icon: FolderInput, onClick: () => onMoveModule(node) }] : []),
          ...(onDuplicateModule ? [{ label: 'Duplicate', icon: Files, shortcut: '⌘D', onClick: () => onDuplicateModule(node) }] : []),
        );
      }
      entries.push(
        { label: 'Copy ID', icon: Copy, shortcut: '⌘C', onClick: () => copyId(node.id) },
      );
      if (canCreate && onDeleteModule) {
        entries.push('divider', { label: 'Delete', icon: Trash2, shortcut: '⌫', danger: true, onClick: () => onDeleteModule(node) });
      }
      return { title: node.name, kind: 'Module', entries };
    }

    if (target.kind === 'story') {
      const story = target.story;
      if (story.archived_at !== null) {
        return {
          title: story.external_id ?? story.title,
          kind: 'Archived user story',
          entries: [
            ...(canCreate && onRestoreUserStory
              ? [{ label: 'Restore', icon: ArchiveRestore, onClick: () => onRestoreUserStory(story) }, 'divider' as const]
              : []),
            { label: 'Copy ID', icon: Copy, shortcut: '⌘C', onClick: () => copyId(story.external_id ?? story.id) },
          ],
        };
      }
      const entries: MenuEntry[] = [
        { label: 'View evidence chain', icon: GitBranch, onClick: () => openEvidenceChain(story.id) },
      ];
      if (canCreate) {
        entries.push(
          'divider',
          ...(onManageCriteria ? [{ label: 'Manage criteria', icon: ListChecks, onClick: () => onManageCriteria(story) }] : []),
          ...(onEditUserStory ? [{ label: 'Edit', icon: Pencil, shortcut: 'E', onClick: () => onEditUserStory(story) }] : []),
          ...(onMoveUserStory ? [{ label: 'Move', icon: FolderInput, onClick: () => onMoveUserStory(story) }] : []),
        );
      }
      entries.push(
        { label: 'Copy ID', icon: Copy, shortcut: '⌘C', onClick: () => copyId(story.external_id ?? story.id) },
      );
      if (canCreate && onDeleteUserStory) {
        entries.push('divider', { label: 'Remove', icon: Trash2, shortcut: '⌫', danger: true, onClick: () => onDeleteUserStory(story) });
      }
      return { title: story.external_id ?? story.title, kind: 'User story', entries };
    }

    const atc = target.atc;
    const href = `/projects/${projectSlug}/atcs/${atc.id}`;
    const entries: MenuEntry[] = [
      { label: 'Open', icon: ArrowRight, shortcut: '⏎', onClick: () => router.push(href) },
      { label: 'Open in new tab', icon: ArrowUpRight, shortcut: '⌘⏎', onClick: () => window.open(href, '_blank', 'noopener') },
    ];
    if (canCreate && onDuplicateAtc && isLiveAtc(atc)) {
      entries.push(
        'divider',
        { label: 'Duplicate', icon: Files, shortcut: '⌘D', onClick: () => onDuplicateAtc(atc) },
      );
    }
    if (canCreate && onArchiveAtc && isLiveAtc(atc)) {
      entries.push(
        { label: 'Archive', icon: Archive, onClick: () => onArchiveAtc(atc) },
      );
    }
    entries.push(
      'divider',
      { label: 'Copy ID', icon: Copy, shortcut: '⌘C', onClick: () => copyId(atc.id) },
    );
    return { title: atc.id, kind: 'ATC', entries };
  }

  function openEvidenceChain(storyId: string) {
    const href = traceabilityHref(projectSlug, { story: storyId });
    const shown = new URLSearchParams(window.location.search).get('story') === storyId
      && window.location.pathname === href.split('?')[0];
    if (!shown) { router.push(href); }
  }

  // Clamp into the viewport so the menu never spills off-screen. Width/height
  // are fixed estimates that match the rendered popover.
  const MENU_W = 230;
  const estH = 56 + entries.length * 28;
  const left = Math.min(state.x, (typeof window !== 'undefined' ? window.innerWidth : 1280) - MENU_W - 8);
  const top = Math.min(state.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - estH - 8);

  return (
    <>
      <div
        className="fixed inset-0 z-50"
        onClick={onClose}
        onContextMenu={(e) => { e.preventDefault(); onClose(); }}
      />
      <div
        ref={menuRef}
        data-testid="explorer-context-menu"
        role="menu"
        onKeyDown={onMenuKeyDown}
        className="fixed z-[51] w-[230px] rounded-2 border border-stroke-3 bg-surface-3 p-1 shadow-pop"
        style={{ left, top }}
        onContextMenu={e => e.preventDefault()}
      >
        <div className="mb-1 border-b border-stroke-1 px-2 py-1.5">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-fg-3">{kind}</div>
          <div className="truncate text-sm font-semibold text-fg-0">{title}</div>
        </div>
        {entries.map((it, i) =>
          it === 'divider'
            ? <div key={`div-${i}`} className="my-1 h-px bg-stroke-1" />
            : (
                <button
                  key={it.label}
                  type="button"
                  role="menuitem"
                  data-testid={`ctx-${it.label.toLowerCase().replace(/\s+/g, '-')}`}
                  data-shortcut={it.shortcut}
                  aria-keyshortcuts={it.shortcut ? ariaShortcut(it.shortcut) : undefined}
                  disabled={!it.onClick}
                  onClick={() => {
                    it.onClick?.();
                    onChosen();
                  }}
                  className={cn(
                    'grid w-full grid-cols-[14px_1fr_auto] items-center gap-2 rounded-1 px-2 py-1.5 text-left text-sm',
                    it.danger
                      ? 'text-signal-fail hover:bg-surface-4'
                      : it.accent
                        ? 'text-accent-hi hover:bg-surface-4'
                        : 'text-fg-1 hover:bg-surface-4',
                    !it.onClick && 'cursor-default opacity-40 hover:bg-transparent',
                  )}
                >
                  <span className="flex items-center justify-center">
                    {it.icon ? <it.icon size={12} /> : null}
                  </span>
                  <span className="flex items-center gap-1.5">
                    {it.label}
                  </span>
                  {it.shortcut ? <span className="kbd">{it.shortcut}</span> : <span />}
                </button>
              ),
        )}
      </div>
    </>
  );
}

// BK-601 — an archived ATC is on screen only under the opt-in, and only in the `all`
// view: it has no run status to filter by, and no chip or roll-up ever counts it.
function isLiveAtc(atc: Atc): boolean {
  return atc.archived_at === null;
}

function atcMatches(atc: Atc, filter: ExplorerFilter): boolean {
  return filter === 'all' || (isLiveAtc(atc) && atc.status === filter);
}

function countAtcs(node: ModuleTreeNode): number {
  let n = node.atcs.filter(isLiveAtc).length;
  for (const c of node.children) { n += countAtcs(c); }
  return n;
}

// Worst-first precedence for the roll-up status dot on container rows (module /
// story). A module shows the most-severe status among the ATCs beneath it, so
// the tree reads at a glance — matches the mockup's per-row dots.
const ROLLUP_ORDER: AtcStatus[] = ['fail', 'blocked', 'running', 'unrun', 'skipped', 'pass'];

function rollupStatus(statuses: AtcStatus[]): AtcStatus | null {
  if (statuses.length === 0) { return null; }
  for (const s of ROLLUP_ORDER) {
    if (statuses.includes(s)) { return s; }
  }
  return null;
}

// node.atcs already holds every ATC in the module (the tree builder buckets
// story-linked ATCs there too), so recursing children alone covers the subtree.
function moduleStatuses(node: ModuleTreeNode): AtcStatus[] {
  const acc = node.atcs.filter(isLiveAtc).map(a => a.status);
  for (const c of node.children) { acc.push(...moduleStatuses(c)); }
  return acc;
}

function countByStatus(tree: ModuleTreeNode[]): Record<ExplorerFilter, number> {
  const acc: Record<ExplorerFilter, number> = { all: 0, fail: 0, blocked: 0, unrun: 0 };
  const walk = (node: ModuleTreeNode) => {
    for (const atc of node.atcs.filter(isLiveAtc)) {
      acc.all += 1;
      if (atc.status === 'fail') { acc.fail += 1; }
      else if (atc.status === 'blocked') { acc.blocked += 1; }
      else if (atc.status === 'unrun') { acc.unrun += 1; }
    }
    for (const child of node.children) { walk(child); }
  };
  for (const node of tree) { walk(node); }
  return acc;
}
