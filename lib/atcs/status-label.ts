import type { AtcStatus } from '@lib/types';

const LABELS: Record<AtcStatus, string> = {
  pass: 'Pass',
  fail: 'Fail',
  blocked: 'Blocked',
  skipped: 'Skipped',
  running: 'Running',
  unrun: 'Unrun',
};

export function atcStatusLabel(status: AtcStatus | string): string {
  return LABELS[status as AtcStatus] ?? String(status);
}

export function latestResultName(status: AtcStatus | string): string {
  return `Latest Run result: ${atcStatusLabel(status)}`;
}

export function rollupResultName(status: AtcStatus | string): string {
  return `Most severe result: ${atcStatusLabel(status)}`;
}
