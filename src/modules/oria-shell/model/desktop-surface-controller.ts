import {
  parseBrowserAssistanceAction,
  type BrowserAssistanceAction,
} from '../../../../electron/shared/browser-assistance';
import { isConnectorWebsite } from '../../../../electron/shared/connector-websites';
import type { OriaCoreProposalReview } from './oriaCoreProposalPreview';
import type { TerminalReadOptions, TerminalReadResult } from '../../../widgets/terminal';
import type {
  BrowserViewReadResult,
  OriaCoreDesktopWorkspaceAction,
  OriaCorePreviewReadResult,
  OriaCoreResolvedPreviewTarget,
  PreviewReadOptions,
} from './desktop-workspace-state';
import type { OriaCoreHostEventView } from './types';

export const PREVIEW_READ_TIMEOUT_MS = 10_000;
const PREVIEW_ACTION_TIMEOUT_MS = 90_000;
const PREVIEW_ACTION_RETENTION_MS = 180_000;
const PREVIEW_ACTION_UNAVAILABLE = JSON.stringify({
  success: false,
  error: 'Browser assistance unavailable or not completed. Do not retry automatically.',
});
const SETTLED_REQUEST_RETENTION_MS = 60_000;
const MAX_SETTLED_REQUESTS_PER_SESSION = 4_096;

export type OriaCoreDesktopReadKind = 'terminal' | 'preview' | 'previewAct' | 'window';

export interface OriaCoreDesktopReadResponse {
  sessionId: string;
  kind: OriaCoreDesktopReadKind;
  requestId: string;
  text: string;
}

export interface WindowBelowResult {
  frontmost: { app: string; title: string } | null;
  note?: string;
  platform: string;
  window: {
    app: string;
    bounds: { x: number; y: number; width: number; height: number };
    id: number;
    title: string;
  } | null;
}

export interface WindowBelowUnavailable {
  error: string;
  platform: string;
}

export interface OriaCoreDesktopSurfacePorts {
  activeSessionId(): string | null;
  readTerminal(sessionId: string, options: TerminalReadOptions): TerminalReadResult | null;
  readPreview(
    sessionId: string,
    options: PreviewReadOptions,
    isCurrent: () => boolean
  ): Promise<OriaCorePreviewReadResult | BrowserViewReadResult | null>;
  bindPreviewAction?(
    sessionId: string,
    requestId: string,
    operation: BrowserAssistanceAction
  ): {
    isCurrent(): boolean;
    run(signal: AbortSignal): Promise<string | null>;
  } | null;
  readWindowBelow(): Promise<WindowBelowResult | WindowBelowUnavailable | null>;
  resolvePreviewTarget(
    sessionId: string,
    target: string
  ): Promise<OriaCoreResolvedPreviewTarget | null>;
  applyReaction(event: OriaCoreHostEventView): void;
  respond(input: OriaCoreDesktopReadResponse): Promise<void | boolean>;
  dispatch(action: OriaCoreDesktopWorkspaceAction): void;
  report(error: string): void;
}

interface PendingRequest {
  kind: OriaCoreDesktopReadKind;
  key: string;
  requestId: string;
  sessionId: string;
  cancelled: Promise<void>;
  cancel(): void;
}

interface PreviewIntent {
  ready?: Promise<boolean>;
  settle?: (opened: boolean) => void;
}

interface SessionRequests {
  pending: Map<string, PendingRequest>;
  answered: Map<string, number>;
  expired: Map<string, number>;
}

const CANCELLED = Symbol('cancelled');
const FAILED = Symbol('failed');

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? (value as Record<string, unknown>)
    : null;
}

function hasOnlyKeys(payload: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(payload);
  return keys.every((key) => allowed.includes(key));
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function readOptions(
  payload: Record<string, unknown>,
  allowWindow: boolean
): TerminalReadOptions | PreviewReadOptions | null {
  if (!hasOnlyKeys(payload, allowWindow ? ['request_id'] : ['request_id', 'start', 'count'])) {
    return null;
  }
  const options: TerminalReadOptions = {};
  if ('start' in payload) {
    if (!Number.isInteger(payload.start) || Number(payload.start) < 0) return null;
    options.start = Number(payload.start);
  }
  if ('count' in payload) {
    if (!Number.isInteger(payload.count) || Number(payload.count) < 1) return null;
    options.count = Number(payload.count);
  }
  return options;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** http(s) preview targets do not need a project workspace (B1 host preview). */
export function isOriaCoreHttpPreviewTarget(target: string): boolean {
  try {
    const parsed = new URL(target.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Main-process / ownership error for file previews outside a project workspace. */
export function isOriaCoreNotProjectWorkspaceError(error: unknown): boolean {
  return /is not a project workspace/i.test(errorMessage(error));
}

function decodedBrowserValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function httpPreviewUrl(value: unknown): string | null {
  const url = nonEmptyString(value);
  return url && !/\s/.test(url) && isOriaCoreHttpPreviewTarget(url) ? url : null;
}

function browserPageInfoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const marker = /^\s*(?:(?:current|page)\s+)?URL:\s*(https?:\/\/\S+)\s*$/im.exec(value);
  return httpPreviewUrl(marker?.[1]);
}

/** Only page metadata and explicit page_info URL markers are navigation evidence. */
function browserNavigationUrl(value: unknown): string | null {
  const seen = new Set<object>();
  let remaining = 256;
  const visit = (candidate: unknown, depth: number): string | null => {
    if (depth > 12 || remaining-- <= 0) return null;
    const parsed = decodedBrowserValue(candidate);
    if (parsed !== candidate) return visit(parsed, depth + 1);
    if (typeof parsed === 'string') return httpPreviewUrl(parsed) ?? browserPageInfoUrl(parsed);
    if (!parsed || typeof parsed !== 'object' || seen.has(parsed)) return null;
    seen.add(parsed);
    const payload = record(parsed);
    if (!payload) return null;
    for (const field of ['current_url', 'currentUrl', 'final_url', 'url', 'page_url']) {
      const url = httpPreviewUrl(payload[field]);
      if (url) return url;
    }
    // Do not recurse into links, DOM content, stdout/stderr properties or other
    // arbitrary data: those routinely contain URLs that were never navigated.
    for (const field of ['page', 'page_info', 'pageInfo', 'navigation', 'result', 'data']) {
      const nested = payload[field];
      const url = visit(nested, depth + 1);
      if (url) return url;
    }
    // Stdout remains arbitrary even if it contains JSON-looking link records.
    return browserPageInfoUrl(payload.output);
  };
  return visit(value, 0);
}

/** Read literal destinations from the runtime's Python browser helper calls. */
function browserCodeNavigationUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Keep quoted strings as tokens so calls mentioned in print/docstrings or
  // comments cannot be mistaken for executed navigation expressions.
  const tokens = (
    value.match(
      /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_]\w*|[^\s]/g
    ) ?? []
  ).filter((token) => !token.startsWith('#'));
  const literal = (token: string | undefined) => {
    if (!token || !/^['"]/.test(token)) return null;
    const delimiter = token.startsWith('"""') || token.startsWith("'''") ? 3 : 1;
    return token.slice(delimiter, -delimiter);
  };
  let destination: string | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const name = tokens[index];
    if (tokens[index + 1] !== '(' || tokens[index - 1] === '.' || tokens[index - 1] === 'def')
      continue;
    if (name === 'new_tab' || name === 'goto_url') {
      const start =
        tokens[index + 2] === 'url' && tokens[index + 3] === '=' ? index + 4 : index + 2;
      destination = httpPreviewUrl(literal(tokens[start]));
    } else if (
      name === 'cdp' &&
      ['Page.navigate', 'Target.createTarget'].includes(literal(tokens[index + 2]) ?? '')
    ) {
      for (let arg = index + 3; arg < tokens.length && tokens[arg] !== ')'; arg += 1) {
        if (tokens[arg] === 'url' && tokens[arg + 1] === '=') {
          destination = httpPreviewUrl(literal(tokens[arg + 2]));
          break;
        }
      }
    }
  }
  return destination;
}

function validReaction(payload: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(payload, ['row_id', 'reactions', 'role'])) return false;
  if (!Number.isInteger(payload.row_id) || Number(payload.row_id) <= 0) return false;
  if (typeof payload.role !== 'string' || !payload.role.trim()) return false;
  if (!Array.isArray(payload.reactions)) return false;
  return payload.reactions.every((value) => {
    const reaction = record(value);
    return Boolean(
      reaction &&
      hasOnlyKeys(reaction, ['emoji', 'author', 'at']) &&
      nonEmptyString(reaction.emoji) &&
      (reaction.author === 'agent' || reaction.author === 'user') &&
      typeof reaction.at === 'number' &&
      Number.isFinite(reaction.at)
    );
  });
}

function requestKind(type: string): OriaCoreDesktopReadKind | null {
  if (type === 'terminal.read.request' || type === 'terminal.read.expire') return 'terminal';
  if (type === 'preview.read.request' || type === 'preview.read.expire') return 'preview';
  if (type === 'preview.act.request' || type === 'preview.act.expire') return 'previewAct';
  if (type === 'window.read.request' || type === 'window.read.expire') return 'window';
  return null;
}

function requestKey(kind: OriaCoreDesktopReadKind, requestId: string): string {
  return `${kind}\u0000${requestId}`;
}

export class OriaCoreDesktopSurfaceController {
  private disposed = false;
  private readonly releasedSessions = new Set<string>();
  private readonly previewIntents = new Map<string, PreviewIntent>();
  private readonly requests = new Map<string, SessionRequests>();
  private assistance?: { pending: PendingRequest; isCurrent(): boolean };
  // The native page grant may survive the gateway request that established it.
  private draft?: {
    sessionId: string;
    requestId: string;
    abort: AbortController;
    isCurrent(): boolean;
  };

  constructor(private readonly ports: OriaCoreDesktopSurfacePorts) {}

  async handle(event: OriaCoreHostEventView): Promise<void> {
    if (this.disposed) return;
    const sessionId = nonEmptyString(event.session_id);
    if (sessionId && this.releasedSessions.has(sessionId)) return;
    const complete = ['message.complete', 'turn.complete', 'turn.completed'].includes(event.type);
    const completion = complete ? record(event.payload) : null;
    const status = completion?.status ?? completion?.stop_reason ?? completion?.stopReason;
    const failed =
      event.transportFailure ||
      event.type === 'host.runtime-exit' ||
      (sessionId &&
        ([
          'session.end',
          'session.error',
          'turn.interrupted',
          'turn.failed',
          'turn.error',
          'error',
        ].includes(event.type) ||
          (typeof status === 'string' &&
            ['interrupted', 'cancelled', 'aborted', 'error', 'failed'].includes(status))));
    if (failed || complete) {
      const pending = this.assistance?.pending;
      if (pending && (pending.sessionId === sessionId || (!sessionId && failed)))
        this.expire(pending.sessionId, pending.requestId, 'previewAct');
      if (failed && (!sessionId || this.draft?.sessionId === sessionId)) this.cancelDraft();
      return;
    }
    if (!sessionId) return;

    const kind = requestKind(event.type);
    if (kind) {
      const payload = record(event.payload);
      if (!payload) return;
      const requestId = nonEmptyString(payload.request_id);
      if (!requestId) return;
      if (
        kind === 'previewAct' &&
        (requestId !== payload.request_id ||
          requestId.length > 256 ||
          sessionId !== event.session_id)
      )
        return;
      if (event.type.endsWith('.expire')) {
        if (!hasOnlyKeys(payload, ['request_id'])) return;
        this.expire(sessionId, requestId, kind);
        return;
      }
      if (kind === 'previewAct') {
        const { request_id: _id, ...operation } = payload;
        await this.handlePreviewAction(
          sessionId,
          requestId,
          parseBrowserAssistanceAction(operation)
        );
        return;
      }
      const options = readOptions(payload, kind === 'window');
      if (!options) return;
      if (kind === 'terminal') {
        await this.handleTerminalRead(sessionId, requestId, options);
      } else if (kind === 'preview') {
        await this.handlePreviewRead(sessionId, requestId, options);
      } else {
        await this.handleWindowRead(sessionId, requestId);
      }
      return;
    }

    const payload = record(event.payload);
    if (!payload) return;

    if (
      event.type === 'browser.progress' ||
      ((event.type === 'tool.start' || event.type === 'tool.complete') &&
        typeof payload.name === 'string' &&
        /^browser_\w+$/.test(payload.name))
    ) {
      const result = decodedBrowserValue(payload.result);
      const resultFields = record(result);
      if (
        event.type === 'tool.complete' &&
        (payload.is_error === true ||
          resultFields?.success === false ||
          Boolean(resultFields?.error) ||
          (typeof resultFields?.exit_code === 'number' && resultFields.exit_code !== 0))
      )
        return;
      const args = decodedBrowserValue(payload.args);
      const argsFields = record(args);
      // Completion data wins over args so redirects mirror the page actually reached.
      const url =
        httpPreviewUrl(payload.url) ??
        browserNavigationUrl(result) ??
        browserNavigationUrl(args) ??
        browserCodeNavigationUrl(argsFields?.code);
      if (url && !this.requiresWebsiteClick(sessionId, url)) {
        await this.resolvePreview(sessionId, url, {
          focus: this.ports.activeSessionId() === sessionId,
          origin: 'tab-nav',
          silent: true,
        });
      }
      return;
    }

    if (event.type === 'preview.open') {
      if (!hasOnlyKeys(payload, ['url', 'label'])) return;
      const target = nonEmptyString(payload.url);
      if (!target || ('label' in payload && typeof payload.label !== 'string')) return;
      if (this.requiresWebsiteClick(sessionId, target)) {
        this.safeReport(
          `Oria Core desktop surface (${sessionId}): Open this website from its connector card or click the link yourself.`
        );
        return;
      }
      const label = typeof payload.label === 'string' ? payload.label.trim() : '';
      await this.resolvePreview(sessionId, target, {
        focus: this.ports.activeSessionId() === sessionId,
        ...(label ? { label } : {}),
      }).catch(() => undefined); // Native event subscribers do not await handle().
      return;
    }

    if (event.type === 'preview.close') {
      if (!hasOnlyKeys(payload, ['url'])) return;
      if ('url' in payload && typeof payload.url !== 'string') return;
      const target = typeof payload.url === 'string' ? payload.url.trim() : '';
      const tabId = target
        ? /^https?:\/\//i.test(target)
          ? `url:${target}`
          : `file:${target}`
        : undefined;
      this.ports.dispatch({ type: 'preview.close', sessionId, ...(tabId ? { tabId } : {}) });
      return;
    }

    if (event.type === 'pane.reveal') {
      if (!hasOnlyKeys(payload, ['pane'])) return;
      const panes = ['chat', 'files', 'terminal', 'review', 'sessions'] as const;
      if (!panes.includes(payload.pane as (typeof panes)[number])) return;
      this.ports.dispatch({
        type: 'pane.reveal',
        sessionId,
        pane: payload.pane as (typeof panes)[number],
        focus: this.ports.activeSessionId() === sessionId,
      });
      return;
    }

    if (event.type === 'message.reaction') {
      if (validReaction(payload)) this.ports.applyReaction(event);
      return;
    }

    if (event.type === 'agent.terminal.output') {
      if (!hasOnlyKeys(payload, ['process_id', 'chunk'])) return;
      const processId = nonEmptyString(payload.process_id);
      if (!processId || typeof payload.chunk !== 'string' || !payload.chunk) return;
      this.ports.dispatch({
        type: 'agent.terminal.output',
        sessionId,
        processId,
        chunk: payload.chunk,
      });
      return;
    }

    if (event.type === 'terminal.close') {
      if (!hasOnlyKeys(payload, ['process_id'])) return;
      const processId = nonEmptyString(payload.process_id);
      if (!processId) return;
      this.ports.dispatch({ type: 'terminal.close', sessionId, processId });
    }
  }

  // Only host events pass here. Explicit user actions (card, settings, manual
  // links) use openPreview directly. A refused navigation must not let the
  // next read silently return the previous tab.
  private requiresWebsiteClick(sessionId: string, target: string): boolean {
    if (!isConnectorWebsite(target)) return false;
    this.replacePreviewIntent(sessionId, { ready: Promise.resolve(false) });
    return true;
  }

  async openPreview(
    sessionId: string,
    target: string,
    options: {
      focus: boolean;
      silent?: boolean;
      origin?: 'tab-nav';
      proposalReview?: OriaCoreProposalReview;
    }
  ): Promise<void> {
    const validSessionId = nonEmptyString(sessionId);
    const validTarget = nonEmptyString(target);
    if (
      !validSessionId ||
      !validTarget ||
      this.disposed ||
      this.releasedSessions.has(validSessionId)
    ) {
      return;
    }
    await this.resolvePreview(validSessionId, validTarget, options);
  }

  /** A document already read by an authorized bridge is a new preview intent too. */
  openResolvedPreview(
    sessionId: string,
    target: OriaCoreResolvedPreviewTarget,
    proposalReview?: OriaCoreProposalReview
  ): void {
    if (!nonEmptyString(sessionId) || this.disposed || this.releasedSessions.has(sessionId)) return;
    this.replacePreviewIntent(sessionId, {});
    this.ports.dispatch({
      type: 'preview.open',
      sessionId,
      target,
      ...(proposalReview ? { proposalReview } : {}),
      focus: this.ports.activeSessionId() === sessionId,
    });
  }

  releaseSession(sessionId: string): void {
    const validSessionId = nonEmptyString(sessionId);
    if (!validSessionId) return;
    this.releasedSessions.add(validSessionId);
    if (this.draft?.sessionId === validSessionId) this.cancelDraft();
    const requests = this.requests.get(validSessionId);
    if (requests) {
      for (const pending of requests.pending.values()) pending.cancel();
      this.requests.delete(validSessionId);
    }
    this.previewIntents.get(validSessionId)?.settle?.(false);
    this.previewIntents.delete(validSessionId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelDraft();
    for (const requests of this.requests.values()) {
      for (const pending of requests.pending.values()) pending.cancel();
    }
    this.requests.clear();
    for (const intent of this.previewIntents.values()) intent.settle?.(false);
    this.previewIntents.clear();
  }

  private ledger(sessionId: string): SessionRequests {
    const current = this.requests.get(sessionId);
    if (current) return current;
    const created: SessionRequests = {
      pending: new Map(),
      answered: new Map(),
      expired: new Map(),
    };
    this.requests.set(sessionId, created);
    return created;
  }

  private begin(
    sessionId: string,
    requestId: string,
    kind: OriaCoreDesktopReadKind,
    abort?: AbortController
  ): PendingRequest | null {
    if (this.disposed || this.releasedSessions.has(sessionId)) return null;
    const ledger = this.ledger(sessionId);
    this.pruneSettled(ledger);
    const key = requestKey(kind, requestId);
    if (ledger.pending.has(key) || ledger.answered.has(key) || ledger.expired.has(key)) {
      return null;
    }
    let cancel!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      cancel = () => {
        abort?.abort();
        resolve();
      };
    });
    const pending = { kind, key, requestId, sessionId, cancelled, cancel };
    ledger.pending.set(key, pending);
    return pending;
  }

  private expire(sessionId: string, requestId: string, kind: OriaCoreDesktopReadKind): void {
    if (
      kind === 'previewAct' &&
      this.draft?.sessionId === sessionId &&
      this.draft.requestId === requestId
    )
      this.cancelDraft();
    const ledger = this.ledger(sessionId);
    const key = requestKey(kind, requestId);
    const pending = ledger.pending.get(key);
    if (pending) {
      ledger.pending.delete(key);
      pending.cancel();
    }
    if (!ledger.answered.has(key)) this.rememberSettled(ledger, 'expired', key);
  }

  private isCurrent(pending: PendingRequest): boolean {
    if (this.disposed || this.releasedSessions.has(pending.sessionId)) return false;
    return this.requests.get(pending.sessionId)?.pending.get(pending.key) === pending;
  }

  private async finish(pending: PendingRequest, text: string): Promise<boolean> {
    if (!this.isCurrent(pending)) return false;
    const ledger = this.requests.get(pending.sessionId);
    if (!ledger) return false;
    ledger.pending.delete(pending.key);
    this.rememberSettled(ledger, 'answered', pending.key);
    try {
      const delivered = await this.ports.respond({
        sessionId: pending.sessionId,
        kind: pending.kind,
        requestId: pending.requestId,
        text,
      });
      return delivered !== false;
    } catch {
      this.safeReport(
        `Oria Core desktop surface (${pending.sessionId}): ${pending.kind} response could not be delivered.`
      );
      return false;
    }
  }

  private pruneSettled(ledger: SessionRequests): void {
    const now = Date.now();
    const cutoff = now - SETTLED_REQUEST_RETENTION_MS;
    for (const settled of [ledger.answered, ledger.expired]) {
      for (const [key, timestamp] of settled) {
        if (timestamp > cutoff) break;
        // Keep one-shot operations deduplicated for the full native consent window.
        if (key.startsWith('previewAct\u0000') && timestamp > now - PREVIEW_ACTION_RETENTION_MS)
          continue;
        settled.delete(key);
      }
    }
  }

  private rememberSettled(
    ledger: SessionRequests,
    state: 'answered' | 'expired',
    key: string
  ): void {
    this.pruneSettled(ledger);
    const target = ledger[state];
    target.delete(key);
    target.set(key, Date.now());
    while (ledger.answered.size + ledger.expired.size > MAX_SETTLED_REQUESTS_PER_SESSION) {
      const answered = ledger.answered.entries().next().value as [string, number] | undefined;
      const expired = ledger.expired.entries().next().value as [string, number] | undefined;
      if (!expired || (answered && answered[1] <= expired[1])) ledger.answered.delete(answered![0]);
      else ledger.expired.delete(expired[0]);
    }
  }

  private async awaitRead<T>(
    pending: PendingRequest,
    read: () => T | Promise<T>,
    timeoutMs?: number
  ): Promise<T | typeof CANCELLED | typeof FAILED> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result: Promise<T | typeof FAILED> = Promise.resolve()
      .then(read)
      .then<T | typeof FAILED, typeof FAILED>(
        (value) => value,
        () => FAILED as typeof FAILED
      );
    const alternatives: Array<Promise<T | typeof CANCELLED | typeof FAILED>> = [
      result,
      pending.cancelled.then(() => CANCELLED),
    ];
    if (timeoutMs !== undefined) {
      alternatives.push(
        new Promise<typeof FAILED>((resolve) => {
          timeout = setTimeout(() => resolve(FAILED), timeoutMs);
        })
      );
    }
    const value = await Promise.race(alternatives);
    if (timeout) clearTimeout(timeout);
    return value;
  }

  private async handleTerminalRead(
    sessionId: string,
    requestId: string,
    options: TerminalReadOptions
  ): Promise<void> {
    const pending = this.begin(sessionId, requestId, 'terminal');
    if (!pending) return;
    const result = await this.awaitRead(pending, () => this.ports.readTerminal(sessionId, options));
    if (result === CANCELLED) return;
    await this.finish(pending, result === FAILED || result === null ? '' : JSON.stringify(result));
  }

  private async handlePreviewRead(
    sessionId: string,
    requestId: string,
    options: PreviewReadOptions
  ): Promise<void> {
    const pending = this.begin(sessionId, requestId, 'preview');
    if (!pending) return;
    // Native event listeners do not await preview.open. Bind the read to that
    // intent before yielding, so a slow authorization cannot expose the old tab.
    const intent = this.previewIntents.get(sessionId);
    const opening = intent?.ready;
    const isCurrent = () =>
      this.isCurrent(pending) && intent === this.previewIntents.get(sessionId);
    const result = await this.awaitRead(
      pending,
      async () => {
        if (opening && !(await opening)) return null;
        if (!isCurrent()) return null;
        return this.ports.readPreview(sessionId, options, isCurrent);
      },
      PREVIEW_READ_TIMEOUT_MS
    );
    if (result === CANCELLED) return;
    await this.finish(
      pending,
      result === FAILED || result === null || !isCurrent() ? '' : JSON.stringify(result)
    );
  }

  private async handleWindowRead(sessionId: string, requestId: string): Promise<void> {
    const pending = this.begin(sessionId, requestId, 'window');
    if (!pending) return;
    const result = await this.awaitRead(pending, () => this.ports.readWindowBelow());
    if (result === CANCELLED) return;
    await this.finish(pending, result === FAILED || result === null ? '' : JSON.stringify(result));
  }

  /** Invalidate immediately, even when the same tab is selected again before the IPC settles. */
  revalidatePreviewAction(): void {
    const active = this.assistance;
    if (active && !active.isCurrent()) active.pending.cancel();
    if (this.draft && !this.draft.isCurrent()) this.cancelDraft();
  }

  cancelPreviewAction(): void {
    this.assistance?.pending.cancel();
    this.cancelDraft();
  }

  private cancelDraft(): void {
    const draft = this.draft;
    this.draft = undefined;
    draft?.abort.abort();
  }

  private async handlePreviewAction(
    sessionId: string,
    requestId: string,
    operation: BrowserAssistanceAction | null
  ): Promise<void> {
    const abort = new AbortController();
    const pending = this.begin(sessionId, requestId, 'previewAct', abort);
    if (!pending) return;
    const intent = this.previewIntents.get(sessionId);
    let text = PREVIEW_ACTION_UNAVAILABLE;
    try {
      // Snapshot the selected tab synchronously. Never follow a pending preview.open
      // or wait for a view to mount, and allow only one consent dialog at a time.
      const binding =
        operation &&
        !this.assistance &&
        !intent?.ready &&
        this.ports.activeSessionId() === sessionId
          ? this.ports.bindPreviewAction?.(sessionId, requestId, operation)
          : null;
      if (binding) {
        const isBound = () =>
          this.ports.activeSessionId() === sessionId &&
          this.previewIntents.get(sessionId) === intent &&
          binding.isCurrent();
        const isCurrent = () => !abort.signal.aborted && this.isCurrent(pending) && isBound();
        this.assistance = { pending, isCurrent };
        const result = await this.awaitRead(
          pending,
          () => (isCurrent() ? binding.run(abort.signal) : null),
          PREVIEW_ACTION_TIMEOUT_MS
        );
        if (typeof result === 'string' && result && isCurrent()) {
          const answer = record(JSON.parse(result));
          if (answer?.success === true) {
            // Read-only and a granted page with no eligible fields both return [].
            // Main ignores cancellation unless this exact request owns a grant.
            this.draft =
              operation?.action === 'submit_form'
                ? undefined
                : { sessionId, requestId, abort, isCurrent: isBound };
          }
          text = result;
        } else {
          abort.abort();
        }
      }
    } catch {
      abort.abort();
    } finally {
      if (this.assistance?.pending === pending) this.assistance = undefined;
    }
    const delivered = await this.finish(pending, text);
    if (!delivered && this.draft?.abort === abort) this.cancelDraft();
  }

  private async resolvePreview(
    sessionId: string,
    target: string,
    options: {
      focus: boolean;
      label?: string;
      silent?: boolean;
      origin?: 'tab-nav';
      proposalReview?: OriaCoreProposalReview;
    }
  ): Promise<void> {
    const intent: PreviewIntent = {};
    intent.ready = new Promise<boolean>((resolve) => {
      intent.settle = resolve;
    });
    this.replacePreviewIntent(sessionId, intent);
    let opened = false;
    try {
      const resolved = await this.ports.resolvePreviewTarget(sessionId, target);
      if (intent !== this.previewIntents.get(sessionId)) return;
      if (!resolved) {
        throw new Error('The target is unavailable.');
      }
      this.ports.dispatch({
        type: 'preview.open',
        sessionId,
        target: resolved,
        ...(options.proposalReview ? { proposalReview: options.proposalReview } : {}),
        ...(options.label ? { label: options.label } : {}),
        ...(options.origin ? { origin: options.origin } : {}),
        focus: options.focus && this.ports.activeSessionId() === sessionId,
      });
      opened = true;
    } catch (error) {
      if (intent !== this.previewIntents.get(sessionId)) return;
      // Silent reloads (watch-driven live refresh) keep the last good content
      // instead of blanking the pane with a surface error.
      if (options.silent) return;
      const recovery = isOriaCoreNotProjectWorkspaceError(error)
        ? 'Open a project workspace for this file, then try again.'
        : 'Check that the target exists and is accessible in this session, then try again.';
      const message = `Could not open preview "${target}": ${errorMessage(error)} ${recovery}`;
      this.safeReport(`Oria Core desktop surface (${sessionId}): ${message}`);
      throw new Error(message);
    } finally {
      intent.settle?.(opened);
      // Later manual reads still use the selected tab after a refused open.
      delete intent.ready;
      delete intent.settle;
    }
  }

  private replacePreviewIntent(sessionId: string, intent: PreviewIntent): void {
    this.previewIntents.get(sessionId)?.settle?.(false);
    this.previewIntents.set(sessionId, intent);
    this.revalidatePreviewAction();
  }

  private safeReport(message: string): void {
    try {
      this.ports.report(message);
    } catch {
      // Reporting must not break the native event stream.
    }
  }
}
