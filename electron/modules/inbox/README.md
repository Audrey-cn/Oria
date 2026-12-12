# Inbox (main process)

## Responsibility

- Persist inbox items to `userData/inbox.json` (list / add / dismiss / clear / mark-read / unread-count).
- Own the **workflow state machine** (C-4): every item carries a `status` of `todo | in-progress | needs-review | done`, with deterministic defaults per type, validated transitions, and an "advance to next" action.
- Emit status-change events so other main-process systems (automations) can react.

## Non-Goals

- Not the renderer toast system (`src/entities/notification`) — that is a separate, in-app/localStorage notification stream.
- Does not itself run automations. It exposes `subscribeInboxStatusChange` as the hook; wiring those changes into automation triggers is C-3.

## Public surface

- `service.ts`: `addInboxItem`, `getInboxItems`, `dismissInboxItem`, `clearInbox`, `markAsRead`, `getUnreadCount`, `setInboxStatus(id, status)`, `advanceInboxStatus(id)`, `subscribeInboxStatusChange(listener)`.
- `workflow.ts` (pure): `InboxStatus`, `INBOX_STATUS_ORDER`, `defaultStatusForType`, `canTransition`, `advanceStatus`, `isInboxStatus`.
- IPC (`ipc.ts`): `inbox:list/add/dismiss/clear/mark-read/unread-count/set-status/advance-status`; broadcasts `inbox:unread-updated`.
- Preload: `window.electronAPI.inbox.{list,add,dismiss,clear,markRead,setStatus,advanceStatus,unreadCount,onUnreadUpdated}`.

## Status model

- Defaults: approval-needed → `todo`, automation-error → `needs-review`, automation-complete → `done`, update-available → `todo`.
- Transitions are mostly forward but allow reopen (`done → todo`) and rework (`needs-review → in-progress`); a no-op (same→same) is rejected. Legacy items without a status are backfilled on read.
- `setInboxStatus` returns `null` (and emits nothing) for a missing item or a disallowed transition.

## Renderer

- `useInbox()` exposes `setStatus` / `advanceStatus`; `InboxNotification` renders a per-item status chip (`data-inbox-status`) and an advance button (`data-inbox-advance`) until the item is Done.

## Verification

- `npm run -s typecheck` / `lint` / `check:boundaries` / `build`
- Unit: `tests/unit/inbox-workflow.test.ts` (pure machine + service persistence/transitions/subscription/legacy backfill)
- `npm run -s verify:electron` (IPC smoke), `npm run -s verify:ui`
