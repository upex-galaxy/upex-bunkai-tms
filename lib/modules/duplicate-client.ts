export interface DuplicatedModule {
  module: { id: string, name: string }
  counts: {
    modules: number
    user_stories: number
    acceptance_criteria: number
    atcs: number
    atcs_skipped: number
  }
}

export type DuplicateModuleResult
  = | { ok: true, duplicated: DuplicatedModule }
    | { ok: false, errorMessage: string };

export async function duplicateModule(
  moduleId: string,
  options: { newName?: string, idempotencyKey: string },
): Promise<DuplicateModuleResult> {
  try {
    const response = await fetch(`/api/v1/modules/${moduleId}/duplicate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': options.idempotencyKey },
      body: JSON.stringify(options.newName === undefined ? {} : { new_name: options.newName }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, errorMessage: body.error?.message ?? 'The server did not say why.' };
    }
    return { ok: true, duplicated: await response.json() as DuplicatedModule };
  }
  catch {
    return { ok: false, errorMessage: 'Network error.' };
  }
}
