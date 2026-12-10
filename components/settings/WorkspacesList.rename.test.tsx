import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

// BK-1993 — who sees the Rename action in Settings > Workspaces. Router and
// toast doubles are ONE object each for the file (GUARDED-TESTS). NOT live-UI evidence.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER = { push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkspacesList } = await import('./WorkspacesList');

type Role = 'owner' | 'admin' | 'member' | 'viewer';

function row(role: Role, slug: string) {
  return { id: `00000000-0000-4000-8000-${slug.padEnd(12, '0')}`, slug, name: `Name ${slug}`, role, memberCount: 3, isActive: false, isSoleOwner: false };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const $ = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe('WorkspacesList Rename action (BK-1993)', () => {
  it('offers Rename on owner rows only, and Leave stays on the others (AC 3.1)', () => {
    act(() => root.render(createElement(WorkspacesList, {
      enableLeaveAction: true,
      workspaces: [row('owner', 'own'), row('admin', 'adm'), row('member', 'mem'), row('viewer', 'view')],
    })));

    expect($('workspace-rename-own')).not.toBeNull();
    expect($('workspace-rename-adm')).toBeNull();
    expect($('workspace-rename-mem')).toBeNull();
    expect($('workspace-rename-view')).toBeNull();
    expect($('workspace-leave-adm')).not.toBeNull();
  });

  it('opens the dialog prefilled with the row name', async () => {
    act(() => root.render(createElement(WorkspacesList, { enableLeaveAction: true, workspaces: [row('owner', 'own')] })));
    await act(async () => {
      $('workspace-rename-own')!.click();
    });

    expect(($('rename-workspace-input') as HTMLInputElement).value).toBe('Name own');
  });
});
