import { bugsListHref, EMPTY_BUGS_FILTERS } from '@lib/bugs/filter-params';

export interface PaletteProject {
  slug: string
  canCreate: boolean
}

export interface PaletteAction {
  id: string
  kind: 'create-atc' | 'create-test' | 'module-bugs'
  label: string
  href: string
  projectName?: string
}

export interface PaletteModuleResult {
  id: string
  name: string
  project_slug: string
  project_name: string
}

function words(text: string): string[] {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).filter(word => word !== '');
}

export function matchesActionQuery(query: string, label: string): boolean {
  const labelWords = words(label);
  return words(query).every(typed => labelWords.some(word => word.startsWith(typed)));
}

export function createActions(project: PaletteProject | null, query: string): PaletteAction[] {
  if (!project?.canCreate) {
    return [];
  }
  const slug = encodeURIComponent(project.slug);
  const actions: PaletteAction[] = [
    { id: 'create-atc', kind: 'create-atc', label: 'Create ATC', href: `/projects/${slug}/atcs/new` },
    { id: 'create-test', kind: 'create-test', label: 'Create Test', href: `/projects/${slug}/tests/new` },
  ];
  return actions.filter(action => matchesActionQuery(query, action.label));
}

export function moduleBugsActions(modules: PaletteModuleResult[]): PaletteAction[] {
  return modules.map(module => ({
    id: `bugs-${module.id}`,
    kind: 'module-bugs',
    label: `Show Bugs in ${module.name}`,
    href: bugsListHref(module.project_slug, { ...EMPTY_BUGS_FILTERS, moduleId: module.id }),
    projectName: module.project_name,
  }));
}
