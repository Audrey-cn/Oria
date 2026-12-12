import { randomUUID } from 'node:crypto';
import type { ConnectorRuntimeStatus } from '../../shared/connector-snapshot';
import type { ConnectorHookConsentResult } from '../../shared/connector-hook';
import type { HookAuditStore } from './hook-audit-store';
import type { HookConsentStore } from './hook-consent-store';
import type { ConnectorOwner, InternalConnectorOwnerId, UnsupportedHookDeclaration } from './types';

const CLOSED_SCOPES = ['connector.status.read', 'ui.notice.write'] as const;

export interface ConnectorHookGestureContext {
  windowType: 'main' | 'thread' | 'quick';
  gesture: boolean;
}

export interface ConnectorHookAdapterOptions {
  consent: HookConsentStore;
  audit: HookAuditStore;
  showStatusNotice: (code: 'connector-ready' | 'connector-degraded') => void | Promise<void>;
  verifyOwner?: (owner: ConnectorOwner) => void | Promise<void>;
}

function closedDeclaration(
  declaration: UnsupportedHookDeclaration
): declaration is UnsupportedHookDeclaration {
  if (
    !declaration ||
    typeof declaration !== 'object' ||
    !declaration.action ||
    typeof declaration.action !== 'object' ||
    !Array.isArray(declaration.scopes)
  ) {
    return false;
  }
  const keys = Object.keys(declaration).sort();
  const actionKeys = Object.keys(declaration.action).sort();
  return (
    keys.join(',') === 'action,event,key,kind,scopes,support' &&
    actionKeys.join(',') === 'code,type' &&
    declaration.kind === 'hook' &&
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(declaration.key) &&
    declaration.event === 'connector.status.changed' &&
    declaration.scopes.length === 2 &&
    declaration.scopes.every((scope, index) => scope === CLOSED_SCOPES[index]) &&
    declaration.action.type === 'show-status-notice' &&
    (declaration.action.code === 'connector-ready' ||
      declaration.action.code === 'connector-degraded') &&
    declaration.support === 'unsupported'
  );
}

export class ConnectorHookAdapter {
  constructor(private readonly options: ConnectorHookAdapterOptions) {}

  grant(
    owner: ConnectorOwner,
    declaration: UnsupportedHookDeclaration,
    context: ConnectorHookGestureContext
  ): ConnectorHookConsentResult {
    this.assertDeclaration(declaration);
    if (context.windowType !== 'main' || context.gesture !== true) {
      throw new Error('Main window gesture required.');
    }
    this.options.consent.grant(owner, declaration, 'main-window');
    return { granted: true, scopes: CLOSED_SCOPES };
  }

  revoke(ownerId: InternalConnectorOwnerId, hookId: string): boolean {
    return this.options.consent.revoke(ownerId, hookId);
  }

  revokeOwner(ownerId: InternalConnectorOwnerId): number {
    return this.options.consent.revokeOwner(ownerId);
  }

  hasConsent(owner: ConnectorOwner, declaration: UnsupportedHookDeclaration): boolean {
    try {
      this.assertDeclaration(declaration);
      return this.options.consent.hasExact(owner, declaration);
    } catch {
      return false;
    }
  }

  pageAudit(input: { cursor?: string; limit: number }) {
    return this.options.audit.page(input);
  }

  async dispatch(
    owner: ConnectorOwner,
    declaration: UnsupportedHookDeclaration,
    input: { status: ConnectorRuntimeStatus }
  ): Promise<boolean> {
    const started = Date.now();
    const correlationId = randomUUID();
    let allowed = false;
    try {
      this.assertDeclaration(declaration);
      await this.options.verifyOwner?.(owner);
      const expectedStatus = declaration.action.code === 'connector-ready' ? 'ready' : 'degraded';
      allowed =
        owner.enabled &&
        input.status === expectedStatus &&
        this.options.consent.hasExact(owner, declaration);
    } catch {
      allowed = false;
    }
    this.options.audit.append({
      correlationId,
      stage: 'decision',
      durationMs: Math.min(Date.now() - started, 60_000),
      decision: allowed ? 'allowed' : 'denied',
      result: allowed ? 'pending' : 'denied',
    });
    if (!allowed) return false;
    this.options.audit.append({
      correlationId,
      stage: 'dispatch',
      durationMs: Math.min(Date.now() - started, 60_000),
      decision: 'allowed',
      result: 'pending',
    });
    try {
      await this.options.showStatusNotice(declaration.action.code);
      this.options.audit.append({
        correlationId,
        stage: 'result',
        durationMs: Math.min(Date.now() - started, 60_000),
        decision: 'allowed',
        result: 'dispatched',
      });
      return true;
    } catch {
      this.options.audit.append({
        correlationId,
        stage: 'result',
        durationMs: Math.min(Date.now() - started, 60_000),
        decision: 'allowed',
        result: 'failed',
      });
      return false;
    }
  }

  flush(): void {
    this.options.consent.flush();
    this.options.audit.flush();
  }

  private assertDeclaration(declaration: UnsupportedHookDeclaration): void {
    if (!closedDeclaration(declaration)) throw new TypeError('Hook declaration is not supported.');
  }
}
