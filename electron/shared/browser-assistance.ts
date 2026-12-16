/** An opaque control belongs to one approved snapshot of the foreground page.
 * There is deliberately no selector, navigation, script or confirmation flag. */
export type BrowserAssistanceAction =
  | { action: 'inspect_page' }
  | { action: 'fill_draft'; ref: string; text: string }
  | { action: 'submit_form'; ref: string };

/** Main process only. Never accepted from or returned to the renderer. */
export type BrowserAssistanceResolver = (
  ownerId: number,
  request: BrowserAssistanceRequest
) => Promise<{ identity: string; isCurrent(): boolean } | null>;

export interface BrowserAssistanceTarget {
  scopeId: string;
  sessionId: string;
  requestId: string;
}

export interface BrowserAssistanceRequest extends BrowserAssistanceTarget {
  expectedUrl: string;
  operation: BrowserAssistanceAction;
}

const reference = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.\d{1,3}$/;
// Reject invisible control/bidi characters that could disguise draft text in a native prompt.
const hiddenControls = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
export function parseBrowserAssistanceAction(value: unknown): BrowserAssistanceAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { action, ref, text } = value as Record<string, unknown>;
  const keys = Object.keys(value);
  if (!keys.includes('action')) return null;
  if (action === 'inspect_page' && keys.length === 1) return { action };
  if (!keys.includes('ref') || typeof ref !== 'string' || !reference.test(ref)) return null;
  if (action === 'submit_form' && keys.length === 2) return { action, ref };
  if (
    action === 'fill_draft' &&
    keys.length === 3 &&
    keys.includes('text') &&
    typeof text === 'string' &&
    text.trim() &&
    text.length <= 2000 &&
    !hiddenControls.test(text.replace(/[\r\n\t]/g, ''))
  )
    return { action, ref, text };
  return null;
}
