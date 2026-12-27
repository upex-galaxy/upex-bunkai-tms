'use client';

import type { CoverageModule } from '@lib/coverage/coverage-view';
import type { DefectHeatmapReport } from '@lib/metrics/defect-heatmap';
import type { MindMapOverlayMode, ModuleOverlay } from '@lib/mind-map/overlay';
import { bugDensityOverlay, coverageOverlay } from '@lib/mind-map/overlay';
import { useCallback, useRef, useState } from 'react';

export type MindMapRollup
  = | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error' }
    | { status: 'ready', overlays: ReadonlyMap<string, ModuleOverlay> };

type MindMapRollups = Record<MindMapOverlayMode, MindMapRollup>;

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) { throw new Error(`HTTP ${response.status}`); }
  return await response.json() as T;
}

const READERS: Record<MindMapOverlayMode, (projectId: string) => Promise<ReadonlyMap<string, ModuleOverlay>>> = {
  'coverage': async (projectId) => {
    const report = await readJson<{ modules: CoverageModule[] }>(`/api/v1/projects/${projectId}/coverage`);
    return new Map(report.modules.map(mod => [mod.module_id, coverageOverlay(mod)]));
  },
  'bug-density': async (projectId) => {
    const report = await readJson<DefectHeatmapReport>(`/api/v1/projects/${projectId}/bugs/heatmap?window=30d`);
    return new Map(report.items.map(item => [item.module_id, bugDensityOverlay(item)]));
  },
};

export function useMindMapRollups(projectId: string) {
  const [rollups, setRollups] = useState<MindMapRollups>({ 'coverage': { status: 'idle' }, 'bug-density': { status: 'idle' } });
  const requested = useRef(new Set<MindMapOverlayMode>());

  const load = useCallback(async (mode: MindMapOverlayMode) => {
    requested.current.add(mode);
    setRollups(previous => ({ ...previous, [mode]: { status: 'loading' } }));
    let next: MindMapRollup;
    try {
      next = { status: 'ready', overlays: await READERS[mode](projectId) };
    }
    catch {
      next = { status: 'error' };
    }
    setRollups(previous => ({ ...previous, [mode]: next }));
  }, [projectId]);

  const ensure = useCallback((mode: MindMapOverlayMode) => {
    if (!requested.current.has(mode)) { void load(mode); }
  }, [load]);

  return { rollups, ensure, retry: load };
}
