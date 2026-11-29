import type { ModuleTreeNode, UserStoryWithChildren } from '@lib/types';

export const STORY_PARAM = 'story';
export const STORY_SCOPE_PARAM = 'scope';

export interface StoryPickerOption {
  id: string
  label: string
}

export interface StoryPickerGroup {
  moduleId: string
  label: string
  stories: StoryPickerOption[]
}

export function storyOptionLabel(story: Pick<UserStoryWithChildren, 'external_id' | 'title'>): string {
  const identifier = story.external_id?.trim();
  return identifier ? `${identifier} ${story.title}` : story.title;
}

function byCreation(a: UserStoryWithChildren, b: UserStoryWithChildren): number {
  if (a.created_at !== b.created_at) { return a.created_at < b.created_at ? -1 : 1; }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function storyPickerGroups(tree: ModuleTreeNode[]): StoryPickerGroup[] {
  const groups: StoryPickerGroup[] = [];
  const visit = (node: ModuleTreeNode, path: string[]) => {
    if (node.archived_at !== null) { return; }
    const names = [...path, node.name];
    const stories = node.user_stories
      .filter(story => story.archived_at === null)
      .sort(byCreation)
      .map(story => ({ id: story.id, label: storyOptionLabel(story) }));
    if (stories.length > 0) {
      groups.push({ moduleId: node.id, label: names.join(' / '), stories });
    }
    node.children.forEach(child => visit(child, names));
  };
  tree.forEach(root => visit(root, []));
  return groups;
}

export function resolveStoryScope(groups: StoryPickerGroup[], scope: string | null): string | null {
  if (!scope) { return null; }
  return groups.some(group => group.moduleId === scope) ? scope : null;
}

export function visibleStoryGroups(groups: StoryPickerGroup[], scope: string | null): StoryPickerGroup[] {
  const active = resolveStoryScope(groups, scope);
  return active ? groups.filter(group => group.moduleId === active) : groups;
}

export function modulesWithDirectStories(tree: ModuleTreeNode[]): Set<string> {
  return new Set(storyPickerGroups(tree).map(group => group.moduleId));
}

export function traceabilityHref(projectSlug: string, target: { story?: string | null, scope?: string | null } = {}): string {
  const params = new URLSearchParams();
  if (target.story) { params.set(STORY_PARAM, target.story); }
  if (target.scope) { params.set(STORY_SCOPE_PARAM, target.scope); }
  const query = params.toString();
  return `/projects/${projectSlug}/traceability${query ? `?${query}` : ''}`;
}
