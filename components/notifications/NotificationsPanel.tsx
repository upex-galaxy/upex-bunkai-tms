'use client';

import type { NotificationRpcRow } from '@app/api/v1/workspaces/[id]/notifications/response';
import { NotificationRow } from '@components/notifications/NotificationRow';
import { Button } from '@components/ui/button';
import { groupNotificationsByDay } from '@lib/notifications/group-by-day';
import {
  formatNotificationsFootLine,
  formatUnreadSummary,
  resolveNotificationsViewState,
} from '@lib/notifications/view';
import { ArrowDown, Bell, CheckCheck, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';

// BK-209 (Slice 3: UI) — the bell-anchored notifications panel. Purely
// presentational: AppSidebar owns the fetch, the Realtime subscription, and
// every mutation (mark-one/mark-all read); this component only renders the
// current state and reports row-level intent via callbacks — mirrors
// ActivityView's split between view-state resolution and I/O. BK-3102 adds
// the load-older control, end foot line and live region (master-design-plan
// §5 D97), built on ActivityView's pattern since the mockup draws none.

interface NotificationsPanelProps {
  items: NotificationRpcRow[]
  unreadCount: number
  loading: boolean
  error: string | null
  markingAll: boolean
  markingIds: ReadonlySet<string>
  hasMore: boolean
  loadingOlder: boolean
  olderError: string | null
  olderAnnouncement: string
  focusFoot: boolean
  onLoadOlder: () => void
  onRetry: () => void
  onMarkAllRead: () => void
  onRowActivate: (notification: NotificationRpcRow) => void
  onMarkOneRead: (notification: NotificationRpcRow) => void
}

export function NotificationsPanel({
  items,
  unreadCount,
  loading,
  error,
  markingAll,
  markingIds,
  hasMore,
  loadingOlder,
  olderError,
  olderAnnouncement,
  focusFoot,
  onLoadOlder,
  onRetry,
  onMarkAllRead,
  onRowActivate,
  onMarkOneRead,
}: NotificationsPanelProps) {
  const state = resolveNotificationsViewState({ loading, error: error !== null, rowCount: items.length });
  const footRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focusFoot) { footRef.current?.focus({ preventScroll: true }); }
  }, [focusFoot]);
  const olderBusy = loadingOlder || markingAll;
  const olderLabel = loadingOlder ? 'Loading…' : olderError === null ? 'Load older notifications' : 'Try again';

  return (
    <section
      data-testid="notificationsPanel"
      role="region"
      aria-label="Notifications"
      className="flex max-h-[560px] w-[380px] flex-col overflow-hidden rounded-3 border border-stroke-2 bg-surface-1 shadow-pop"
    >
      <header className="flex items-center gap-3 border-b border-stroke-1 px-4 py-3">
        <h2 className="text-sm font-semibold text-fg-0">Notifications</h2>
        <span data-testid="notifications_summary" className="text-xs text-fg-3">
          {formatUnreadSummary(unreadCount)}
        </span>
        <button
          type="button"
          data-testid="notifications_mark_all_read"
          disabled={unreadCount === 0 || markingAll}
          onClick={onMarkAllRead}
          className="ml-auto inline-flex items-center gap-1 rounded-2 px-2 py-1 text-xs font-medium text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg-0 disabled:pointer-events-none disabled:cursor-default disabled:opacity-40"
        >
          <CheckCheck size={13} />
          {markingAll ? 'Marking…' : 'Mark all as read'}
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {state === 'loading' && (
          <div data-testid="notifications_skeleton" className="flex flex-col gap-4 p-4" aria-hidden="true">
            {[0, 1, 2].map(i => (
              <div key={i} className="flex flex-col gap-1.5">
                <div className="h-3 w-3/4 animate-status-pulse rounded-1 bg-surface-3" />
                <div className="h-2.5 w-1/3 animate-status-pulse rounded-1 bg-surface-3" />
              </div>
            ))}
          </div>
        )}

        {state === 'error' && (
          <div data-testid="notifications_error" className="flex flex-col items-start gap-3 p-4">
            <p className="m-0 text-sm text-fg-2">{error}</p>
            <Button
              type="button"
              size="sm"
              data-testid="notifications_retry"
              onClick={onRetry}
            >
              <RefreshCw size={12} />
              Retry
            </Button>
          </div>
        )}

        {state === 'empty' && (
          <div data-testid="notifications_empty" className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <Bell size={18} className="text-fg-3" />
            <span className="text-sm font-semibold text-fg-1">No notifications yet</span>
            {/* PO Answer, comments.md 2026-07-16 — frozen empty-state copy. */}
            <span className="max-w-[36ch] text-xs text-fg-3">
              Important workspace events will appear here.
            </span>
          </div>
        )}

        {state === 'rows' && (
          <div data-testid="notifications_list">
            {/* Design intent (business-rules.md): "items grouped by day
                (Today, Yesterday, then dates)" — `items` already arrives
                newest-first from the RPC, so grouping only buckets, it
                never re-sorts. */}
            {groupNotificationsByDay(items).map(group => (
              <div key={group.label} data-testid="notifications_day_group">
                <div
                  data-testid="notifications_day_group_label"
                  className="border-b border-stroke-1 bg-surface-1 px-4 py-1.5 text-2xs font-medium uppercase tracking-[0.06em] text-fg-3"
                >
                  {group.label}
                </div>
                {group.items.map(item => (
                  <NotificationRow
                    key={item.id}
                    notification={item}
                    marking={markingIds.has(item.id)}
                    onMarkRead={() => onMarkOneRead(item)}
                    onOpen={() => onRowActivate(item)}
                  />
                ))}
              </div>
            ))}
            {hasMore && (
              <div className="flex flex-col items-center gap-2 border-t border-stroke-1 px-4 py-3">
                {olderError !== null && (
                  <p data-testid="notifications_older_error" role="status" className="m-0 text-center text-sm text-fg-2">
                    {olderError}
                  </p>
                )}
                <Button
                  type="button"
                  size="sm"
                  data-testid="notifications_load_older"
                  aria-disabled={olderBusy}
                  className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  onClick={olderBusy ? undefined : onLoadOlder}
                >
                  {olderError === null ? <ArrowDown size={12} /> : <RefreshCw size={13} />}
                  {olderLabel}
                </Button>
              </div>
            )}
            {!hasMore && (
              <div
                ref={footRef}
                tabIndex={-1}
                data-testid="notifications_foot"
                className="border-t border-stroke-1 px-4 py-2 font-mono text-xs text-fg-3 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-accent"
              >
                {formatNotificationsFootLine(items.length)}
              </div>
            )}
          </div>
        )}
        <div aria-live="polite" data-testid="notifications_older_status" className="sr-only">
          {olderAnnouncement}
        </div>
      </div>
    </section>
  );
}
