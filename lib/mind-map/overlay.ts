import type { CoverageModule, ModuleStatusChipTone } from '@lib/coverage/coverage-view';
import type { DefectHeatmapReportItem, HeatBucket } from '@lib/metrics/defect-heatmap';
import { coverageFractionLabel, resolveModuleStatusChip } from '@lib/coverage/coverage-view';

export type MindMapOverlayMode = 'coverage' | 'bug-density';
export type MindMapMode = 'topology' | MindMapOverlayMode;

export interface ModuleOverlay {
  annotation: string
  description: string
  accent: string
}

export interface MindMapLegend {
  entries: [label: string, color: string][]
  note?: string
}

export const NEUTRAL_ACCENT = 'var(--stroke-strong)';

const COVERAGE_STATE: Record<ModuleStatusChipTone, { word: string, legend: string, accent: string }> = {
  pass: { word: 'covered', legend: 'Covered', accent: 'var(--pass)' },
  skipped: { word: 'never run', legend: 'Never run', accent: 'var(--skipped)' },
  fail: { word: 'gap', legend: 'Gap', accent: 'var(--fail)' },
  neutral: { word: 'no ACs', legend: 'No ACs', accent: NEUTRAL_ACCENT },
};

const HEAT_STATE: Record<HeatBucket, { word: string, range: string, accent: string }> = {
  clean: { word: 'Clean', range: '0', accent: NEUTRAL_ACCENT },
  low: { word: 'Low', range: '1-2', accent: 'var(--fg-3)' },
  elevated: { word: 'Elevated', range: '3-4', accent: 'var(--blocked)' },
  hotspot: { word: 'Hotspot', range: '5+', accent: 'var(--fail)' },
};

export const MIND_MAP_LEGENDS: Record<MindMapMode, MindMapLegend> = {
  'topology': {
    entries: [
      ['Module', 'var(--fg-3)'],
      ['User story', 'var(--accent)'],
      ['Pass', 'var(--pass)'],
      ['Fail', 'var(--fail)'],
      ['Blocked', 'var(--blocked)'],
      ['Running', 'var(--running)'],
      ['Unrun or skipped', 'var(--skipped)'],
    ],
  },
  'coverage': {
    entries: Object.values(COVERAGE_STATE).map(state => [state.legend, state.accent]),
    note: 'Counts each Module\'s own user stories',
  },
  'bug-density': {
    entries: Object.values(HEAT_STATE).map(state => [`${state.word} (${state.range})`, state.accent]),
    note: 'Bugs of any status filed in the last 30 days, sub-Modules included',
  },
};

export function coverageOverlay(mod: CoverageModule): ModuleOverlay {
  const chip = resolveModuleStatusChip(mod);
  const { word, accent } = COVERAGE_STATE[chip.tone];
  if (chip.tone === 'neutral') {
    return { annotation: word, description: chip.label, accent };
  }
  const ratio = coverageFractionLabel(mod).replaceAll(' ', '');
  return {
    annotation: `${ratio} · ${word}`,
    description: `${ratio} acceptance criteria with an ATC, ${chip.label}`,
    accent,
  };
}

export function bugDensityOverlay(item: Pick<DefectHeatmapReportItem, 'defect_count' | 'heat'>): ModuleOverlay {
  const { word, accent } = HEAT_STATE[item.heat];
  return {
    annotation: `${item.defect_count} · ${word}`,
    description: `${item.defect_count} ${item.defect_count === 1 ? 'bug' : 'bugs'} in the last 30 days, ${word}`,
    accent,
  };
}

function columns(char: string): number {
  return (char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
}

export function fitLabel(label: string, maxColumns: number): string {
  const chars = [...label];
  if (chars.reduce((sum, char) => sum + columns(char), 0) <= maxColumns) { return label; }
  let used = 1;
  let kept = '';
  for (const char of chars) {
    used += columns(char);
    if (used > maxColumns) { break; }
    kept += char;
  }
  return `${kept.trimEnd()}…`;
}
