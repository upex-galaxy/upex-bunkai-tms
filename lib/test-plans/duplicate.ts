import { TEST_PLAN_NAME_MAX } from '@lib/test-plans/validation';

export interface DuplicatedTestPlan {
  test_plan: { id: string, name: string }
  copied_count: number
  left_out_count: number
}

export function suggestedCopyName(sourceName: string): string {
  return `Copy of ${sourceName}`
    .slice(0, TEST_PLAN_NAME_MAX)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();
}

export function leftOutMessage(count: number): string | undefined {
  if (count <= 0) { return undefined; }
  return count === 1 ? '1 archived Test was left out' : `${count} archived Tests were left out`;
}
