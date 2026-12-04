import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import { BILLING_ACTIVITY_ACTIONS } from '@/lib/activity/constants';

function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .map(line => line.replace(/\s--.*$/, ''))
    .join('\n');
}

const read = (file: string) => withoutComments(readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8'));
const code = read('0155_billing_activity_read_policy.sql');
const feed = read('0154_billing_activity_feed.sql');

function actionList(text: string): string[] {
  return [...text.matchAll(/'(workspace\.[a-z_]+)'/g)].map(m => m[1]).sort();
}

describe('0155 activity_log billing read policy', () => {
  it('covers exactly the seven billing actions the app and the feed function name', () => {
    const feedList = feed.slice(feed.indexOf('v_billing_actions'), feed.indexOf('v_items'));
    expect(actionList(code)).toEqual([...BILLING_ACTIVITY_ACTIONS].sort());
    expect(actionList(code)).toEqual(actionList(feedList));
  });

  it('is a restrictive select policy gated on the owner helper', () => {
    expect(code).toMatch(/create policy activity_log_select_billing_owner_only\s+on public\.activity_log\s+as restrictive\s+for select/);
    expect(code).toMatch(/action <> all \(array\[/);
    expect(code).toMatch(/or public\.bunkai_is_workspace_owner\(workspace_id\)/);
  });

  it('is idempotent and leaves the member policy and the table grants alone', () => {
    expect(code).toMatch(/drop policy if exists activity_log_select_billing_owner_only on public\.activity_log;/);
    expect(code).not.toMatch(/activity_log_select_workspace_member/);
    expect(code).not.toMatch(/\b(grant|revoke|alter table|insert|update|delete)\b/i);
  });
});
