export type TestPlanArchiveAction = 'archive' | 'restore';

export type TestPlanArchiveResult
  = | { ok: true, changed: boolean }
    | { ok: false, forbidden: boolean, errorMessage: string };

interface ApiErrorBody {
  error?: { message?: string }
}

export async function setTestPlanArchived(testPlanId: string, action: TestPlanArchiveAction): Promise<TestPlanArchiveResult> {
  try {
    const response = await fetch(`/api/v1/test-plans/${testPlanId}/${action}`, { method: 'POST' });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
      return {
        ok: false,
        forbidden: response.status === 403,
        errorMessage: body.error?.message ?? 'The server did not say why.',
      };
    }
    const body = (await response.json().catch(() => ({}))) as { test_plan?: { changed?: unknown } };
    return { ok: true, changed: body.test_plan?.changed === true };
  }
  catch {
    return { ok: false, forbidden: false, errorMessage: 'Network error.' };
  }
}
