import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const FILE = '0172_atc_client_grants_narrowed.sql';
const TABLES = ['atcs', 'atc_steps', 'atc_assertions', 'atc_acceptance_criteria'];

function read(file: string): string {
  return readFileSync(new URL(file, dir), 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');
}

const code = read(FILE);
const statements = code.split(';').map(text => text.trim().replace(/\s+/g, ' ')).filter(Boolean);

describe('narrow client grants on the ATC tables (migration)', () => {
  for (const table of TABLES) {
    it(`takes every client write on ${table} and keeps its reads`, () => {
      expect(statements).toContain(`revoke insert, update, delete, truncate, references, trigger on public.${table} from public, anon, authenticated`);
      for (const verb of ['insert', 'update', 'delete']) {
        expect(statements).toContain(`drop policy if exists ${table}_${verb}_workspace_role_member_plus on public.${table}`);
      }
    });
  }

  it('takes the client execute on bunkai_save_atc and keeps the function', () => {
    expect(statements).toContain('revoke execute on function public.bunkai_save_atc(uuid, text, text, text[], uuid, jsonb, jsonb, uuid[]) from public, anon, authenticated');
    expect(code).not.toMatch(/drop function/i);
  });

  it('only revokes and drops policies, so it can be applied twice', () => {
    expect(statements.every(text => /^(?:revoke|drop policy if exists) /.test(text))).toBe(true);
    expect(code).not.toMatch(/_select_|revoke (?:all|select)|service_role/);
  });

  it('no later migration gives the client writes back', () => {
    const later = readdirSync(dir).filter(file => file.endsWith('.sql') && file > FILE).map(read).join('\n');
    const grants = later.split(';').filter(text => /\bgrant (?:all|insert|update|delete)\b/i.test(text) && /\b(?:anon|authenticated|public)\b/i.test(text.split(/\bto\b/i).at(-1)!));
    expect(grants.filter(text => /\bpublic\.(?:atcs|atc_steps|atc_assertions|atc_acceptance_criteria)\b/.test(text))).toEqual([]);
    expect(later).not.toMatch(/grant execute on function public\.bunkai_save_atc/i);
  });
});
