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
const { QueueConfirmDialog } = await import('@components/tracker-settings/QueueConfirmDialog');
const { ChangeMemberRoleModal } = await import('@components/workspaces/ChangeMemberRoleModal');
const { RemoveMemberModal } = await import('@components/workspaces/RemoveMemberModal');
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
  cancel: string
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
    name: 'Remove display name',
    dialog: 'display-name-remove-dialog',
    cancel: 'display-name-remove-cancel',
    open: async () => {
      mount(createElement(DisplayNameForm, { ownName: 'Elena Vargas', providerName: null }));
      await act(async () => { byId('display-name-remove')!.click(); });
    },
    dismissed: () => byId('display-name-remove-dialog') === null,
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

  test('a second Enter lands on the focused Cancel and keeps it open', async () => {
    await c.open();
    expect(document.activeElement).toBe(byId(c.cancel));
    await click(document.activeElement);
    expect(c.dismissed()).toBe(false);

    elapse(1000);
    await click(byId(c.cancel));
    expect(c.dismissed()).toBe(true);
  });

  test('Escape closes it at once', async () => {
    await c.open();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(c.dismissed()).toBe(true);
  });
});
