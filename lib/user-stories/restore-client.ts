export interface RestoredUserStory {
  id: string
  title: string
  changed: boolean
  user_stories: number
  acceptance_criteria: number
  atcs: number
}

export type RestoreUserStoryResult
  = | { ok: true, restored: RestoredUserStory }
    | { ok: false, errorMessage: string };

export async function restoreUserStory(storyId: string): Promise<RestoreUserStoryResult> {
  try {
    const response = await fetch(`/api/v1/user-stories/${storyId}/restore`, { method: 'POST' });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, errorMessage: body.error?.message ?? 'The server did not say why.' };
    }
    const body = await response.json() as { restored: RestoredUserStory };
    return { ok: true, restored: body.restored };
  }
  catch {
    return { ok: false, errorMessage: 'Network error.' };
  }
}
