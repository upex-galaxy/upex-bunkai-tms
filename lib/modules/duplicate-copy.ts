import type { DuplicatedModule } from './duplicate-client';
import { counted, joined } from './restore-copy';

type Counts = DuplicatedModule['counts'];

function copiedParts(counts: Counts): string[] {
  return [
    counted(Math.max(counts.modules - 1, 0), 'sub-module', 'sub-modules'),
    counted(counts.user_stories, 'user story', 'user stories'),
    counted(counts.acceptance_criteria, 'acceptance criterion', 'acceptance criteria'),
    counted(counts.atcs, 'ATC', 'ATCs'),
  ].filter((part): part is string => part !== null);
}

export function duplicateModuleToast({ module, counts }: DuplicatedModule): string {
  const parts = copiedParts(counts);
  const created = parts.length === 0 ? `Created "${module.name}".` : `Created "${module.name}" with ${joined(parts)}.`;
  if (counts.atcs_skipped === 0) { return created; }
  return counts.atcs_skipped === 1
    ? `${created} 1 ATC was left out because it could not keep its user story.`
    : `${created} ${counts.atcs_skipped} ATCs were left out because they could not keep their user story.`;
}

export function formatModuleDuplicated(action: string, payload: Record<string, unknown>): string | null {
  if (action !== 'module.duplicated') { return null; }
  const count = (key: string) => (typeof payload[key] === 'number' ? payload[key] : 0);
  const parts = copiedParts({
    modules: count('modules'),
    user_stories: count('user_stories'),
    acceptance_criteria: count('acceptance_criteria'),
    atcs: count('atcs'),
    atcs_skipped: 0,
  });
  const source = typeof payload.source_name === 'string' && payload.source_name !== '' ? payload.source_name : 'another module';
  const copied = parts.length === 0 ? `From ${source}` : `From ${source}, with ${joined(parts)}`;
  const skipped = counted(count('atcs_skipped'), 'ATC', 'ATCs');
  return skipped === null ? copied : `${copied}. ${skipped} left out`;
}
