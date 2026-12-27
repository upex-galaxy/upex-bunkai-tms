'use client';

import type { MindMapMode, MindMapOverlayMode, ModuleOverlay } from '@lib/mind-map/overlay';
import type { ModuleTreeNode } from '@lib/types';
import { Button } from '@components/ui/button';
import { latestResultName } from '@lib/atcs/status-label';
import { fitLabel, MIND_MAP_LEGENDS, NEUTRAL_ACCENT } from '@lib/mind-map/overlay';
import { shortSlug } from '@lib/utils';
import { Minus, Plus, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useMindMapRollups } from './use-mind-map-rollups';

type NodeKind = 'module' | 'story' | 'atc';

interface GraphNode {
  id: string
  atcId?: string
  moduleId?: string
  label: string
  sub?: string
  kind: NodeKind
  status?: string
  layer?: string
  x: number
  y: number
}

interface GraphEdge {
  from: string
  to: string
}

const COL = 250; // horizontal gap between depth levels
const ROW = 34; // vertical gap between sibling leaves
const PAD = 36;
const NODE_W = 200;
const NODE_H = 26;

const STATUS_VAR: Record<string, string> = {
  pass: 'var(--pass)',
  fail: 'var(--fail)',
  blocked: 'var(--blocked)',
  skipped: 'var(--skipped)',
  running: 'var(--running)',
  unrun: 'var(--skipped)',
};

function buildGraph(roots: ModuleTreeNode[]) {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const yById = new Map<string, number>();
  let cursor = 0;
  let maxDepth = 0;

  const place = (
    node: Omit<GraphNode, 'x' | 'y'>,
    depth: number,
    childIds: string[],
  ): string => {
    let y: number;
    if (childIds.length > 0) {
      const first = yById.get(childIds[0]) ?? 0;
      const last = yById.get(childIds[childIds.length - 1]) ?? first;
      y = (first + last) / 2;
    }
    else {
      y = cursor * ROW + PAD;
      cursor += 1;
    }
    yById.set(node.id, y);
    maxDepth = Math.max(maxDepth, depth);
    nodes.push({ ...node, x: depth * COL + PAD, y });
    for (const c of childIds) { edges.push({ from: node.id, to: c }); }
    return node.id;
  };

  const placeAtc = (atc: ModuleTreeNode['atcs'][number], depth: number): string =>
    place(
      { id: `a:${atc.id}`, atcId: atc.id, label: shortSlug(atc.slug), sub: atc.title, kind: 'atc', status: atc.status, layer: atc.layer },
      depth,
      [],
    );

  const placeStory = (story: ModuleTreeNode['user_stories'][number], depth: number): string => {
    const kids = story.atcs.map(a => placeAtc(a, depth + 1));
    return place(
      { id: `s:${story.id}`, label: story.external_id ?? 'US', sub: story.title, kind: 'story' },
      depth,
      kids,
    );
  };

  const placeModule = (mod: ModuleTreeNode, depth: number): string => {
    const kids: string[] = [];
    for (const child of mod.children) { kids.push(placeModule(child, depth + 1)); }
    for (const story of mod.user_stories) { kids.push(placeStory(story, depth + 1)); }
    const storyIds = new Set(mod.user_stories.map(s => s.id));
    for (const atc of mod.atcs.filter(a => !storyIds.has(a.user_story_id))) {
      kids.push(placeAtc(atc, depth + 1));
    }
    return place(
      { id: `m:${mod.id}`, moduleId: mod.id, label: mod.name, kind: 'module' },
      depth,
      kids,
    );
  };

  for (const root of roots) { placeModule(root, 0); }

  const width = (maxDepth + 1) * COL + PAD;
  const height = Math.max(cursor, 1) * ROW + PAD;
  return { nodes, edges, width, height };
}

const MODES: { key: MindMapMode, label: string }[] = [
  { key: 'topology', label: 'Topology' },
  { key: 'coverage', label: 'Coverage' },
  { key: 'bug-density', label: 'Bug density' },
];

const LOADING_COPY: Record<MindMapOverlayMode, string> = {
  'coverage': 'Loading coverage…',
  'bug-density': 'Loading bug density…',
};

const ERROR_COPY: Record<MindMapOverlayMode, string> = {
  'coverage': 'Could not load coverage.',
  'bug-density': 'Could not load bug density.',
};

const MUTED_ACCENT = 'var(--stroke-3)';
const LABEL_COLUMN_W = 7;
const ANNOTATION_COLUMN_W = 6;
const LABEL_LEFT = 12;
const ANNOTATION_RIGHT = 10;
const ANNOTATION_GAP = 8;

function moduleLabelColumns(annotation: string | undefined): number {
  const annotationWidth = annotation ? annotation.length * ANNOTATION_COLUMN_W + ANNOTATION_GAP : 0;
  return Math.floor((NODE_W - LABEL_LEFT - ANNOTATION_RIGHT - annotationWidth) / LABEL_COLUMN_W);
}

function topologyAccent(node: GraphNode): string {
  if (node.kind === 'module') { return 'var(--fg-3)'; }
  if (node.kind === 'story') { return 'var(--accent)'; }
  return STATUS_VAR[node.status ?? 'unrun'] ?? 'var(--skipped)';
}

export function MindMapView({ tree, projectId, projectSlug }: { tree: ModuleTreeNode[], projectId: string, projectSlug: string }) {
  const router = useRouter();
  const { nodes, edges, width, height } = useMemo(() => buildGraph(tree), [tree]);
  const [scale, setScale] = useState(1);
  const nodeById = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);

  const [mode, setMode] = useState<MindMapMode>('topology');
  const { rollups, ensure, retry } = useMindMapRollups(projectId);
  const overlayMode = mode === 'topology' ? null : mode;
  const rollup = overlayMode && rollups[overlayMode];
  const overlays = rollup?.status === 'ready' ? rollup.overlays : null;
  const legend = MIND_MAP_LEGENDS[mode];

  const selectMode = (next: MindMapMode) => {
    setMode(next);
    if (next !== 'topology') { ensure(next); }
  };

  const empty = nodes.length === 0;

  return (
    <main className="relative flex flex-1 overflow-hidden bg-surface-0">
      {/* Mode switcher */}
      <div className="absolute left-3 top-3 z-10 flex max-w-[calc(100%-9rem)] flex-wrap items-center gap-2">
        <div data-testid="mind-map-modes" className="seg">
          {MODES.map(m => (
            <button key={m.key} type="button" aria-pressed={m.key === mode} onClick={() => selectMode(m.key)}>
              {m.label}
            </button>
          ))}
        </div>
        {overlayMode && rollup?.status === 'loading' && (
          <p role="status" data-testid="mind-map-loading" className="m-0 inline-flex h-6 items-center gap-1.5 rounded-2 border border-stroke-2 bg-surface-2 px-2 text-xs text-fg-2">
            <RefreshCw size={12} aria-hidden="true" className="motion-safe:animate-spin" />
            {LOADING_COPY[overlayMode]}
          </p>
        )}
        {overlayMode && rollup?.status === 'error' && (
          <div role="alert" data-testid="mind-map-error" className="inline-flex items-center gap-1.5 rounded-2 border border-stroke-2 bg-surface-2 pl-2 text-xs text-signal-fail">
            {ERROR_COPY[overlayMode]}
            <Button type="button" variant="ghost" size="sm" data-testid="mind-map-retry" onClick={() => void retry(overlayMode)}>
              Retry
            </Button>
          </div>
        )}
      </div>

      {/* Zoom controls */}
      <div className="absolute right-3 top-3 z-10 flex items-center gap-1">
        <button
          type="button"
          onClick={() => setScale(s => Math.min(1.8, +(s + 0.2).toFixed(2)))}
          title="Zoom in"
          aria-label="Zoom in"
          className="flex size-6 items-center justify-center rounded-1 border border-stroke-2 bg-surface-2 text-fg-2 hover:text-fg-0 active:scale-95"
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          onClick={() => setScale(s => Math.max(0.5, +(s - 0.2).toFixed(2)))}
          title="Zoom out"
          aria-label="Zoom out"
          className="flex size-6 items-center justify-center rounded-1 border border-stroke-2 bg-surface-2 text-fg-2 hover:text-fg-0 active:scale-95"
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          onClick={() => setScale(1)}
          title="Reset zoom"
          className="flex h-6 items-center rounded-1 border border-stroke-2 bg-surface-2 px-2 text-xs text-fg-2 hover:text-fg-0 active:scale-95"
        >
          Fit
        </button>
      </div>

      {/* Legend */}
      <div data-testid="mind-map-legend" className="absolute bottom-3 left-3 right-3 z-10 flex w-fit flex-wrap items-center gap-x-3 gap-y-1 rounded-3 border border-stroke-2 bg-surface-2/90 px-3 py-2 text-xs backdrop-blur">
        {legend.entries.map(([label, color]) => (
          <span key={label} className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-2">
            <span className="inline-block size-2 rounded-[2px]" style={{ background: color }} />
            {label}
          </span>
        ))}
        {legend.note && <span className="text-fg-3">{legend.note}</span>}
      </div>

      {empty
        ? (
            <div className="flex flex-1 items-center justify-center text-sm text-fg-4">
              Nothing to map yet — add modules, stories and ATCs to see the topology.
            </div>
          )
        : (
            <div
              data-testid="mind-map-canvas"
              className="flex-1 overflow-auto pb-16 pt-8"
              style={{
                backgroundImage: 'radial-gradient(rgba(255,255,255,0.04) 1px, transparent 1px)',
                backgroundSize: '22px 22px',
              }}
            >
              <svg
                width={width * scale}
                height={height * scale}
                viewBox={`0 0 ${width} ${height}`}
                className="block"
              >
                {edges.map((e, i) => {
                  const a = nodeById.get(e.from);
                  const b = nodeById.get(e.to);
                  if (!a || !b) { return null; }
                  const x1 = a.x + NODE_W;
                  const y1 = a.y;
                  const x2 = b.x;
                  const y2 = b.y;
                  const mid = (x1 + x2) / 2;
                  return (
                    <path
                      key={i}
                      d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke="var(--stroke-3)"
                      strokeWidth={1}
                    />
                  );
                })}
                {nodes.map((n) => {
                  const top = n.y - NODE_H / 2;
                  const muted = overlayMode !== null && n.kind !== 'module';
                  const overlay: ModuleOverlay | undefined = n.moduleId ? overlays?.get(n.moduleId) : undefined;
                  const accent = overlayMode === null
                    ? topologyAccent(n)
                    : muted ? MUTED_ACCENT : overlay?.accent ?? NEUTRAL_ACCENT;
                  const labelColor = overlayMode === null
                    ? (n.kind === 'story' ? 'var(--accent)' : 'var(--fg-3)')
                    : muted ? 'var(--fg-3)' : 'var(--fg-1)';
                  const label = overlayMode !== null && n.kind === 'module'
                    ? fitLabel(n.label, moduleLabelColumns(overlay?.annotation))
                    : n.label;
                  const moduleName = overlay ? `${n.label}, ${overlay.description}` : n.label;
                  const rightText = overlayMode === null ? n.layer : overlay?.annotation;
                  const inner = (
                    <g>
                      {overlayMode !== null && n.kind === 'module' && <title>{moduleName}</title>}
                      {n.kind === 'atc' && <title>{latestResultName(n.status ?? 'unrun')}</title>}
                      <rect
                        x={n.x}
                        y={top}
                        width={NODE_W}
                        height={NODE_H}
                        rx={5}
                        fill="var(--bg-2)"
                        stroke={overlay?.accent ?? 'var(--stroke-2)'}
                        strokeWidth={1}
                      />
                      <rect x={n.x} y={top} width={3} height={NODE_H} rx={1.5} fill={accent} />
                      <text
                        x={n.x + LABEL_LEFT}
                        y={n.y + 4}
                        fontSize={11.5}
                        fill="var(--fg-1)"
                        className="font-sans"
                      >
                        <tspan fontFamily="var(--font-mono)" fill={labelColor}>
                          {label}
                        </tspan>
                        {n.sub ? <tspan fill={muted ? 'var(--fg-3)' : 'var(--fg-2)'}>{`  ${truncate(n.sub, 22)}`}</tspan> : null}
                      </text>
                      {rightText
                        ? (
                            <text x={n.x + NODE_W - ANNOTATION_RIGHT} y={n.y + 4} fontSize={9.5} textAnchor="end" fill={overlay ? 'var(--fg-1)' : 'var(--fg-4)'} fontFamily="var(--font-mono)">
                              {rightText}
                            </text>
                          )
                        : null}
                    </g>
                  );
                  return n.atcId
                    ? (
                        <g
                          key={n.id}
                          role="link"
                          aria-label={`${n.label} ${n.sub}, ${latestResultName(n.status ?? 'unrun')}`}
                          tabIndex={0}
                          className="cursor-pointer"
                          onClick={() => router.push(`/projects/${projectSlug}/atcs/${n.atcId}`)}
                          onKeyDown={(ev) => {
                            if (ev.key === 'Enter') { router.push(`/projects/${projectSlug}/atcs/${n.atcId}`); }
                          }}
                        >
                          {inner}
                        </g>
                      )
                    : (
                        <g key={n.id} {...(overlayMode !== null && n.kind === 'module' && { 'role': 'img', 'aria-label': moduleName })}>
                          {inner}
                        </g>
                      );
                })}
              </svg>
            </div>
          )}
    </main>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
