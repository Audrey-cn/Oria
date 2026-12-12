/**
 * Approval payloads cross window kinds: `sendToSession` fans one request out to
 * the main window AND to whichever thread/quick window owns the session. The
 * shared automation browser's active-tab URL reaches those payloads as a `url`
 * target (see `adaptToolPermissionSurface`'s `facts.browser.currentUrl` fallback),
 * which is exactly the data class `preview:cdp-page-info` and
 * `browser:agent-activity` already gate. Non-main recipients get the request
 * without it; the main window keeps it because that is where the browser panel
 * lives.
 *
 * `adaptToolPermissionSurface` builds `url` targets from either the tool's own
 * `input.url` / `input.origin` or that shared-session fallback, so a target that
 * is not one of the input's own strings is shared state. Dropping those for
 * non-main windows keeps every request URL the agent itself supplied.
 */

import type { WindowType } from '../window-registry/types';
import type { PendingToolCall } from './types';
import type { ApprovalResolution } from './approval-manager';

function inputString(input: unknown, key: 'url' | 'origin'): string | undefined {
  const value =
    input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function withoutSharedUrls(call: PendingToolCall): PendingToolCall {
  const targets = call.targets;
  if (!targets?.some((item) => item.kind === 'url')) return call;
  const own = new Set(
    [inputString(call.input, 'url'), inputString(call.input, 'origin')].filter(Boolean)
  );
  return { ...call, targets: targets.filter((item) => item.kind !== 'url' || own.has(item.value)) };
}

export function approvalPayloadFor(
  recipient: WindowType,
  call: PendingToolCall | ApprovalResolution
): PendingToolCall | ApprovalResolution {
  return recipient === 'main' || !('targets' in call) ? call : withoutSharedUrls(call);
}
