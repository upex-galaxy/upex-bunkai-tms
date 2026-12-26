import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let clockSkew = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockSkew;
afterAll(() => { performance.now = realNow; });
function elapse(ms: number) { clockSkew += ms; }

const ROUTER = { push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => ROUTER, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
void mock.module('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
void mock.module('@app/(app)/atcs/actions', () => ({
  revalidateAfterAtcBulkEdit: async () => {},
  revalidateAfterArchiveChange: async () => {},
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AtcBulkEditOverlay } = await import('@components/atcs/AtcBulkEditDialog');
const { ArchiveAtcOverlay } = await import('@components/atcs/ArchiveAtcDialog');
const { BugBulkEditOverlay } = await import('@components/bugs/BugBulkEditDialog');
const { DisconnectJiraDialog } = await import('@components/settings/DisconnectJiraDialog');
const { DisplayNameForm } = await import('@components/settings/DisplayNameForm');
const { RevokeTokenModal } = await import('@components/settings/RevokeTokenModal');
const { IssueTokenModal } = await import('@components/settings/IssueTokenModal');
const { DeleteWorkspaceModal } = await import('@components/settings/DeleteWorkspaceModal');
const { LeaveWorkspaceModal } = await import('@components/settings/LeaveWorkspaceModal');
const { SavedViewDeleteDialog, SavedViewNameDialog } = await import('@components/saved-views/SavedViewDialogs');
const { CloseTestPlanDialog } = await import('@components/test-plans/CloseTestPlanDialog');
const { EvidenceLightbox } = await import('@components/runs/EvidenceLightbox');
const { QueueConfirmDialog } = await import('@components/tracker-settings/QueueConfirmDialog');
const { ChangeMemberRoleModal } = await import('@components/workspaces/ChangeMemberRoleModal');
const { RemoveMemberModal } = await import('@components/workspaces/RemoveMemberModal');
const { BugArchiveButton } = await import('@components/bugs/BugArchiveControls');
const { TestArchiveButton } = await import('@components/tests/TestArchiveControls');

const realFetch = globalThis.fetch;
globalThis.fetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

let dismissals = 0;
const dismiss = () => { dismissals += 1; };
const called = () => dismissals > 0;
const noop = () => {};
let unmount: (() => void) | null = null;

afterEach(() => {
  unmount?.();
  unmount = null;
  dismissals = 0;
  document.body.innerHTML = '';
});

interface Case {
  name: string
  dialog: string
  cancel: string | null
  open: () => Promise<void>
  dismissed: () => boolean
}

function mount(node: ReturnType<typeof createElement>) {
  const opener = document.createElement('button');
  document.body.appendChild(opener);
  opener.focus();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(node); });
  unmount = () => { act(() => root.unmount()); };
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const LIGHTBOX_IMAGE = {
  id: 'a1',
  run_id: 'r1',
  run_step_id: 's1',
  filename: 'a1.png',
  content_type: 'image/png',
  byte_size: 1024,
  status: 'committed',
  created_by: 'me',
  created_at: '2026-10-19T10:00:00Z',
  committed_at: '2026-10-19T10:00:05Z',
};
const openByCallback = (node: () => ReturnType<typeof createElement>) => async () => { mount(node()); };

const CASES: Case[] = [
  {
    name: 'ATC Library bulk edit',
    dialog: 'atc-bulk-modal',
    cancel: 'atc-bulk-cancel',
    open: openByCallback(() => createElement(AtcBulkEditOverlay, { projectId: 'p1', items: [{ id: '1', version: 1 }], change: { field: 'layer', layer: 'API' }, hiddenCount: 0, onFinished: noop, onCancel: dismiss })),
    dismissed: called,
  },
  {
    name: 'Bugs bulk edit',
    dialog: 'bugs-bulk-modal',
    cancel: 'bugs-bulk-cancel',
    open: openByCallback(() => createElement(BugBulkEditOverlay, { projectId: 'p1', items: [{ id: '1', version: 1 }], change: { field: 'severity', severity: 'P3' }, hiddenCount: 0, onWritten: noop, onUnknown: noop, onClose: dismiss })),
    dismissed: called,
  },
  {
    name: 'Archive ATC',
    dialog: 'archive-atc-modal',
    cancel: 'archive-atc-cancel',
    open: openByCallback(() => createElement(ArchiveAtcOverlay, { atc: { id: '1', title: 'Login' }, onArchived: noop, onCancel: dismiss })),
    dismissed: called,
  },
  {
    name: 'Disconnect Jira',
    dialog: 'jira-disconnect-dialog',
    cancel: 'jira-disconnect-cancel',
    open: openByCallback(() => createElement(DisconnectJiraDialog, { open: true, submitting: false, onConfirm: noop, onCancel: dismiss })),
    dismissed: called,
  },
  {
    name: 'Queue confirmation',
    dialog: 'queue-confirm-dialog',
    cancel: 'queue-confirm-cancel',
    open: openByCallback(() => createElement(QueueConfirmDialog, { queueCount: 3, destinationKey: 'BK', submitting: false, onConfirm: noop, onCancel: dismiss })),
    dismissed: called,
  },
  {
    name: 'Change member role',
    dialog: 'change-member-role-modal',
    cancel: 'change-member-role-cancel',
    open: openByCallback(() => createElement(ChangeMemberRoleModal, { workspaceId: 'w1', workspaceName: 'Acme', change: { userId: 'u1', email: 'mia@acme.test', from: 'member', to: 'viewer' }, onClose: dismiss, onChanged: noop, onRefused: noop })),
    dismissed: called,
  },
  {
    name: 'Remove member',
    dialog: 'remove-member-modal',
    cancel: 'remove-member-cancel',
    open: openByCallback(() => createElement(RemoveMemberModal, { workspaceId: 'w1', workspaceName: 'Acme', member: { userId: 'u1', email: 'mia@acme.test', role: 'member' }, onClose: dismiss, onRemoved: noop, onRefused: noop })),
    dismissed: called,
  },
  {
    name: 'Archive Test',
    dialog: 'archive-test-modal',
    cancel: 'archive-test-cancel',
    open: async () => {
      mount(createElement(TestArchiveButton, { test: { id: 't1', title: 'Login', version: 1, runCount: 0, plans: [] } }));
      await act(async () => { byId('test-detail-archive')!.click(); });
    },
    dismissed: () => byId('archive-test-modal') === null,
  },
  {
    name: 'Archive defect',
    dialog: 'archive-bug-modal',
    cancel: 'archive-bug-cancel',
    open: async () => {
      mount(createElement(BugArchiveButton, { bug: { id: 'b1', title: 'Pay button is dead' } }));
      await act(async () => { byId('bug-detail-archive')!.click(); });
    },
    dismissed: () => byId('archive-bug-modal') === null,
  },
  {
    name: 'Remove display name',
    dialog: 'display-name-remove-dialog',
    cancel: 'display-name-remove-cancel',
    open: async () => {
      mount(createElement(DisplayNameForm, { ownName: 'Elena Vargas', providerName: null }));
      await act(async () => { byId('display-name-remove')!.click(); });
    },
    dismissed: () => byId('display-name-remove-dialog') === null,
  },
  {
    name: 'Revoke token',
    dialog: 'revoke-token-modal',
    cancel: null,
    open: openByCallback(() => createElement(RevokeTokenModal, { token: { id: 't1', name: 'ci-deploy', prefix: 'abcd' }, onClose: dismiss })),
    dismissed: called,
  },
  {
    name: 'Issue token',
    dialog: 'issue-token-modal',
    cancel: null,
    open: openByCallback(() => createElement(IssueTokenModal, { open: true, workspaces: [], onClose: dismiss })),
    dismissed: called,
  },
  {
    name: 'Delete workspace',
    dialog: 'delete-workspace-modal',
    cancel: null,
    open: openByCallback(() => createElement(DeleteWorkspaceModal, { workspace: { id: 'w1', slug: 'acme', name: 'Acme', otherMemberCount: 0 }, onClose: dismiss })),
    dismissed: called,
  },
  {
    name: 'Leave workspace',
    dialog: 'leave-workspace-modal',
    cancel: null,
    open: openByCallback(() => createElement(LeaveWorkspaceModal, { workspace: { id: 'w1', slug: 'acme', name: 'Acme', isActive: false }, onClose: dismiss, onLeft: noop })),
    dismissed: called,
  },
  {
    name: 'Saved view name',
    dialog: 'saved-view-name-dialog',
    cancel: null,
    open: openByCallback(() => createElement(SavedViewNameDialog, { open: true, title: 'Save view', submitLabel: 'Save', initialName: '', onSubmit: async () => null, onClose: dismiss, testId: 'saved-view-name-dialog' })),
    dismissed: called,
  },
  {
    name: 'Saved view delete',
    dialog: 'saved-view-delete-dialog',
    cancel: null,
    open: openByCallback(() => createElement(SavedViewDeleteDialog, { name: 'Blockers', onConfirm: async () => null, onClose: dismiss, testId: 'saved-view-delete-dialog' })),
    dismissed: called,
  },
  {
    name: 'Close test plan',
    dialog: 'close-plan-dialog',
    cancel: null,
    open: openByCallback(() => createElement(CloseTestPlanDialog, { open: true, onClose: dismiss, planId: 'p1', planName: 'Release', notRunCount: 0, onClosed: noop })),
    dismissed: called,
  },
  {
    name: 'Evidence lightbox',
    dialog: 'runner-evidence-lightbox',
    cancel: 'runner-evidence-lightbox-close',
    open: openByCallback(() => createElement(EvidenceLightbox, { attachments: [LIGHTBOX_IMAGE], openId: 'a1', onSelect: noop, onClose: dismiss })),
    dismissed: called,
  },
];

function backdrop(c: Case): HTMLElement {
  return byId(c.dialog)!.closest<HTMLElement>('.fixed.inset-0')!;
}

async function click(el: Element | null) {
  await act(async () => { (el as HTMLElement).click(); });
}

describe.each(CASES)('$name confirmation', (c) => {
  test('the second click of a double click lands on the backdrop and keeps it open', async () => {
    await c.open();
    await click(backdrop(c));
    expect(c.dismissed()).toBe(false);
    expect(byId(c.dialog)).not.toBeNull();

    elapse(1000);
    await click(backdrop(c));
    expect(c.dismissed()).toBe(true);
  });

  test.skipIf(c.cancel === null)('a second Enter lands on the focused Cancel and keeps it open', async () => {
    await c.open();
    expect(document.activeElement).toBe(byId(c.cancel!));
    await click(document.activeElement);
    expect(c.dismissed()).toBe(false);

    elapse(1000);
    await click(byId(c.cancel!));
    expect(c.dismissed()).toBe(true);
  });

  test('Escape closes it at once', async () => {
    await c.open();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(c.dismissed()).toBe(true);
  });
});

describe('a second activation of the confirm button never submits twice', () => {
  test('Revoke token sends one request', async () => {
    let requests = 0;
    const pending = globalThis.fetch;
    globalThis.fetch = (async () => {
      requests += 1;
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    try {
      mount(createElement(RevokeTokenModal, { token: { id: 't1', name: 'ci-deploy', prefix: 'abcd' }, onClose: dismiss }));
      const confirm = byId('revoke-token-confirm')!;
      await act(async () => {
        confirm.click();
        confirm.click();
      });
      expect(requests).toBe(1);
    }
    finally {
      globalThis.fetch = pending;
    }
  });

  test('Saved view delete confirms once', async () => {
    let confirms = 0;
    mount(createElement(SavedViewDeleteDialog, {
      name: 'Blockers',
      onConfirm: async () => {
        confirms += 1;
        return new Promise<string | null>(() => {});
      },
      onClose: dismiss,
      testId: 'saved-view-delete-dialog',
    }));
    const confirm = byId('saved-view-delete-dialog-confirm')!;
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(confirms).toBe(1);
  });
});
