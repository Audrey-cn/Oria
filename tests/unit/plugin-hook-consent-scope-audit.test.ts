import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HookAuditStore,
  HookAuditStoreReadError,
} from '@electron/modules/connectors/hook-audit-store';
import { HookConsentStore } from '@electron/modules/connectors/hook-consent-store';
import { ConnectorHookAdapter } from '@electron/modules/connectors/hook-adapter';
import { ConnectorBroker } from '@electron/modules/connectors/connector-broker';
import { ConnectorStore } from '@electron/modules/connectors/connector-store';
import { serializeConnectorSnapshot } from '@electron/shared/connector-snapshot';
import {
  configureConnectorBroker,
  configureConnectorPersistence,
} from '@electron/modules/connectors';
import type {
  ConnectorOwner,
  UnsupportedHookDeclaration,
} from '@electron/modules/connectors/types';

const roots: string[] = [];

function root(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `newcc-hook-${label}-`));
  roots.push(path);
  return path;
}

function owner(fill = 'a', enabled = true): ConnectorOwner {
  const ownerId = `owner_${fill.repeat(64).slice(0, 64)}` as ConnectorOwner['ownerId'];
  const packageDigest = fill.repeat(64).slice(0, 64);
  const declarationDigest = (fill === 'a' ? 'b' : 'c').repeat(64);
  const hook: UnsupportedHookDeclaration = {
    kind: 'hook',
    key: 'status-note',
    event: 'connector.status.changed',
    scopes: ['connector.status.read', 'ui.notice.write'],
    action: { type: 'show-status-notice', code: 'connector-ready' },
    support: 'unsupported',
  };
  return {
    ownerId,
    pluginId: 'fixture-plugin',
    packageRoot: '/managed/fixture',
    packageDigest,
    declarationDigest,
    enabled,
    inventory: {
      schemaVersion: 1,
      provenance: {
        ownerId,
        pluginId: 'fixture-plugin',
        installedVersion: '1.0.0',
        packageDigest,
        declarationDigest,
        sourceKind: 'local',
        installationKind: 'local-path',
      },
      packageEntries: [],
      declarations: [hook],
    },
  };
}

function declaration(selected = owner()): UnsupportedHookDeclaration {
  const hook = selected.inventory.declarations.find(
    (candidate): candidate is UnsupportedHookDeclaration => candidate.kind === 'hook'
  );
  if (!hook) throw new Error('Expected Hook fixture.');
  return hook;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('closed plugin Hook v1 gate', () => {
  it('does not grant on install/enable and accepts only an explicit exact-owner gesture', async () => {
    const storageRoot = root('consent');
    const consent = new HookConsentStore(join(storageRoot, 'consent.json'));
    const audit = new HookAuditStore(join(storageRoot, 'audit.jsonl'));
    const showStatusNotice = vi.fn();
    const adapter = new ConnectorHookAdapter({ consent, audit, showStatusNotice });
    const selected = owner();
    const hook = declaration(selected);

    await adapter.dispatch(selected, hook, { status: 'ready' });
    expect(showStatusNotice).not.toHaveBeenCalled();
    expect(audit.page({ limit: 100 }).records.map((record) => record.stage)).toEqual(['decision']);

    const grant = adapter.grant(selected, hook, { windowType: 'main', gesture: true });
    expect(grant).toEqual({
      granted: true,
      scopes: ['connector.status.read', 'ui.notice.write'],
    });
    await adapter.dispatch(selected, hook, { status: 'ready' });
    expect(showStatusNotice).toHaveBeenCalledWith('connector-ready');
    expect(
      audit
        .page({ limit: 100 })
        .records.slice(-3)
        .map((record) => record.stage)
    ).toEqual(['decision', 'dispatch', 'result']);
  });

  it('binds consent to exact owner/version/digests/scopes and revokes owner dispatch synchronously', async () => {
    const storageRoot = root('binding');
    const consent = new HookConsentStore(join(storageRoot, 'consent.json'));
    const audit = new HookAuditStore(join(storageRoot, 'audit.jsonl'));
    const showStatusNotice = vi.fn();
    const adapter = new ConnectorHookAdapter({ consent, audit, showStatusNotice });
    const first = owner();
    const hook = declaration(first);
    adapter.grant(first, hook, { windowType: 'main', gesture: true });

    const changed = {
      ...first,
      packageDigest: 'f'.repeat(64),
      inventory: {
        ...first.inventory,
        provenance: {
          ...first.inventory.provenance,
          installedVersion: '2.0.0',
          packageDigest: 'f'.repeat(64),
        },
      },
    };
    await adapter.dispatch(changed, declaration(changed), { status: 'ready' });
    expect(showStatusNotice).not.toHaveBeenCalled();

    adapter.revokeOwner(first.ownerId);
    await adapter.dispatch(first, hook, { status: 'ready' });
    expect(showStatusNotice).not.toHaveBeenCalled();
    expect(consent.snapshot().records).toEqual([]);
  });

  it('rejects unauthorized gestures and every capability outside the exact Hook v1 allowlist', () => {
    const storageRoot = root('deny');
    const adapter = new ConnectorHookAdapter({
      consent: new HookConsentStore(join(storageRoot, 'consent.json')),
      audit: new HookAuditStore(join(storageRoot, 'audit.jsonl')),
      showStatusNotice: vi.fn(),
    });
    const selected = owner();
    const hook = declaration(selected);
    expect(() => adapter.grant(selected, hook, { windowType: 'thread', gesture: true })).toThrow(
      'Main window gesture required'
    );
    expect(() => adapter.grant(selected, hook, { windowType: 'main', gesture: false })).toThrow(
      'Main window gesture required'
    );
    for (const injected of [
      { ...hook, event: 'tool.completed' },
      { ...hook, scopes: [...hook.scopes, 'network.read'] },
      { ...hook, action: { type: 'shell', code: 'connector-ready' } },
      { ...hook, command: '/private/command', token: 'fixture-secret' },
    ]) {
      expect(() =>
        adapter.grant(selected, injected as never, { windowType: 'main', gesture: true })
      ).toThrow('Hook declaration is not supported');
    }
  });

  it('persists owner-only consent and fails closed on future/corrupt state', () => {
    const storageRoot = root('consent-persist');
    const path = join(storageRoot, 'consent.json');
    const selected = owner();
    const first = new HookConsentStore(path);
    first.grant(selected, declaration(selected), 'main-window');
    const restarted = new HookConsentStore(path);
    expect(restarted.hasExact(selected, declaration(selected))).toBe(true);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);

    writeFileSync(path, JSON.stringify({ schemaVersion: 999, records: [] }), { mode: 0o600 });
    expect(() => new HookConsentStore(path)).toThrow();
  });

  it('writes redacted fsynced audit records, survives restart and pages with stable cursors', () => {
    const storageRoot = root('audit');
    const path = join(storageRoot, 'audit.jsonl');
    const audit = new HookAuditStore(path);
    const first = audit.append({
      correlationId: '11111111-1111-4111-8111-111111111111',
      stage: 'decision',
      durationMs: 0,
      decision: 'allowed',
      result: 'pending',
    });
    audit.append({
      correlationId: first.correlationId,
      stage: 'result',
      durationMs: 4,
      decision: 'allowed',
      result: 'dispatched',
    });
    const restarted = new HookAuditStore(path);
    const page = restarted.page({ cursor: first.cursor, limit: 1 });
    expect(page.records).toHaveLength(1);
    expect(page.records[0]?.stage).toBe('result');
    expect(JSON.stringify(page)).not.toMatch(
      /token|credential|account|command|workspace|path|prompt|tool.?input|secret/i
    );
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('recovers one torn final record but rejects a malformed non-final record', () => {
    const storageRoot = root('audit-recovery');
    const path = join(storageRoot, 'audit.jsonl');
    const audit = new HookAuditStore(path);
    audit.append({
      correlationId: '22222222-2222-4222-8222-222222222222',
      stage: 'decision',
      durationMs: 0,
      decision: 'denied',
      result: 'denied',
    });
    writeFileSync(path, `${readFileSync(path, 'utf8')}{"torn":`, { mode: 0o600 });
    expect(new HookAuditStore(path).page({ limit: 10 }).records).toHaveLength(1);

    writeFileSync(path, `{"broken":\n${readFileSync(path, 'utf8')}`, { mode: 0o600 });
    expect(() => new HookAuditStore(path)).toThrow(HookAuditStoreReadError);
  });

  it('retains monotonic sequence and stable retained cursors across 30-day compaction restart', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const storageRoot = root('audit-retention');
    const path = join(storageRoot, 'audit.jsonl');
    const audit = new HookAuditStore(path);
    audit.append({
      correlationId: '55555555-5555-4555-8555-555555555555',
      stage: 'decision',
      durationMs: 0,
      decision: 'denied',
      result: 'denied',
    });
    vi.setSystemTime(new Date('2026-02-02T00:00:00.000Z'));
    const retained = audit.append({
      correlationId: '66666666-6666-4666-8666-666666666666',
      stage: 'result',
      durationMs: 2,
      decision: 'allowed',
      result: 'dispatched',
    });
    expect(retained.sequence).toBe(2);
    expect(new HookAuditStore(path).page({ limit: 10 }).records).toEqual([
      expect.objectContaining({ sequence: 2, cursor: retained.cursor }),
    ]);
  });

  it('keeps the sequence high-water after every record expires across compaction restart', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const storageRoot = root('audit-empty-retention');
    const path = join(storageRoot, 'audit.jsonl');
    const first = new HookAuditStore(path).append({
      correlationId: '77777777-7777-4777-8777-777777777777',
      stage: 'decision',
      durationMs: 0,
      decision: 'denied',
      result: 'denied',
    });
    vi.setSystemTime(new Date('2026-02-02T00:00:00.000Z'));
    const compacted = new HookAuditStore(path);
    expect(compacted.page({ limit: 10 }).records).toEqual([]);
    const next = compacted.append({
      correlationId: '88888888-8888-4888-8888-888888888888',
      stage: 'decision',
      durationMs: 0,
      decision: 'denied',
      result: 'denied',
    });
    expect(next.sequence).toBeGreaterThan(first.sequence);
    expect(new HookAuditStore(path).page({ limit: 10 }).records).toEqual([
      expect.objectContaining({ sequence: next.sequence, cursor: next.cursor }),
    ]);
  });

  it('fails closed when the compacted sequence high-water HMAC is altered', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const storageRoot = root('audit-checkpoint-hmac');
    const path = join(storageRoot, 'audit.jsonl');
    new HookAuditStore(path).append({
      correlationId: '99999999-9999-4999-8999-999999999999',
      stage: 'decision',
      durationMs: 0,
      decision: 'denied',
      result: 'denied',
    });
    vi.setSystemTime(new Date('2026-02-02T00:00:00.000Z'));
    new HookAuditStore(path);
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('"sequenceHighWater":1', '"sequenceHighWater":2'),
      { mode: 0o600 }
    );
    expect(() => new HookAuditStore(path)).toThrow(HookAuditStoreReadError);
  });

  it('projects only explicit consent through the broker and revokes before disable teardown', async () => {
    const storageRoot = root('broker');
    const consent = new HookConsentStore(join(storageRoot, 'consent.json'));
    const showStatusNotice = vi.fn();
    const hookAdapter = new ConnectorHookAdapter({
      consent,
      audit: new HookAuditStore(join(storageRoot, 'audit.jsonl')),
      showStatusNotice,
    });
    const runtimeRegistry = {
      upsert: vi.fn(),
      connect: vi.fn(),
      remove: vi.fn(async () => undefined),
      observe: vi.fn(),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner: vi.fn(),
      list: vi.fn(() => []),
    };
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(storageRoot, 'broker.json')),
      runtimeRegistry: runtimeRegistry as never,
      toolRegistration: {
        registerOwnerTools: vi.fn(),
        unregisterOwnerTools: vi.fn(),
      },
      hookAdapter,
    });
    const selected = owner();
    await broker.stage(selected);
    await broker.activate(selected.ownerId);
    const before = broker.snapshot().entries.find((entry) => entry.kind === 'hook');
    expect(before).toMatchObject({ status: 'needs-setup' });
    expect(before).not.toHaveProperty('errorCode');

    await broker.grantHookConsent(before!.entryId, 'status-note');
    const grantedSnapshot = serializeConnectorSnapshot(broker.snapshot());
    expect(grantedSnapshot.entries.find((entry) => entry.kind === 'hook')).toMatchObject({
      status: 'ready',
    });
    await broker.deactivate(selected.ownerId, 'disable');
    expect(consent.snapshot().records).toEqual([]);
    expect(broker.snapshot().entries.find((entry) => entry.kind === 'hook')).toMatchObject({
      status: 'disabled',
    });
    expect(showStatusNotice).not.toHaveBeenCalled();
  });

  it('keeps plugin Hook v1 physically separate from workspace shell hook entry points', () => {
    for (const path of [
      'electron/modules/connectors/hook-adapter.ts',
      'electron/modules/connectors/connector-broker.ts',
      'electron/modules/connectors/index.ts',
      'electron/modules/connectors/ipc.ts',
    ]) {
      const source = readFileSync(path, 'utf8');
      expect(source).not.toMatch(/modules\/hooks|runPreToolUse|runPostToolUse|runUserPromptSubmit/);
    }
  });

  it('re-resolves current owner integrity before every broker status dispatch', async () => {
    const storageRoot = root('dispatch-integrity');
    configureConnectorPersistence(storageRoot);
    const base = owner();
    const selected: ConnectorOwner = {
      ...base,
      inventory: {
        ...base.inventory,
        declarations: [
          ...base.inventory.declarations,
          {
            kind: 'mcp',
            key: 'status-source',
            transport: 'stdio',
            runtime: {
              executable: 'managed-package',
              relativeExecutable: 'bin/status-source',
              args: [],
            },
            requiredComponents: [],
          },
        ],
      },
    };
    let current: ConnectorOwner | undefined = selected;
    const showStatusNotice = vi.fn();
    const broker = configureConnectorBroker({
      runtimeRegistry: {
        upsert: vi.fn(),
        connect: vi.fn(),
        remove: vi.fn(),
        observe: vi.fn(),
        onChanged: vi.fn(() => () => undefined),
        leaseTool: vi.fn(),
        callLease: vi.fn(),
        agentToolName: vi.fn(),
        revokeOwner: vi.fn(),
        list: vi.fn(() => []),
      } as never,
      toolRegistration: {
        registerOwnerTools: vi.fn(),
        unregisterOwnerTools: vi.fn(),
      },
      resolveOwner: async () => current,
      showHookStatusNotice: showStatusNotice,
    });
    await broker.stage(selected);
    const hookEntry = broker.snapshot().entries.find((entry) => entry.kind === 'hook');
    await broker.grantHookConsent(hookEntry!.entryId, 'status-note');
    const internal = broker as unknown as {
      owners: Map<string, { entries: Array<{ persisted: { kind: string }; status: string }> }>;
      publish(): void;
    };
    const source = [...internal.owners.values()][0]!.entries.find(
      (entry) => entry.persisted.kind === 'mcp'
    )!;

    const invalidOwners: Array<ConnectorOwner | undefined> = [
      undefined,
      {
        ...selected,
        packageDigest: 'f'.repeat(64),
        inventory: {
          ...selected.inventory,
          provenance: {
            ...selected.inventory.provenance,
            packageDigest: 'f'.repeat(64),
          },
        },
      },
      {
        ...selected,
        declarationDigest: 'e'.repeat(64),
        inventory: {
          ...selected.inventory,
          provenance: {
            ...selected.inventory.provenance,
            declarationDigest: 'e'.repeat(64),
          },
        },
      },
      {
        ...selected,
        ownerId: `owner_${'d'.repeat(64)}` as ConnectorOwner['ownerId'],
        inventory: {
          ...selected.inventory,
          provenance: {
            ...selected.inventory.provenance,
            ownerId: `owner_${'d'.repeat(64)}` as ConnectorOwner['ownerId'],
          },
        },
      },
    ];
    for (const invalid of invalidOwners) {
      current = invalid;
      source.status = 'connecting';
      internal.publish();
      source.status = 'ready';
      internal.publish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(showStatusNotice).not.toHaveBeenCalled();
    expect(
      broker
        .getHookAudit({ limit: 100 })
        .records.filter(
          (record) =>
            record.stage === 'decision' &&
            record.decision === 'denied' &&
            record.result === 'denied'
        )
    ).toHaveLength(invalidOwners.length);

    current = selected;
    source.status = 'connecting';
    internal.publish();
    source.status = 'ready';
    internal.publish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showStatusNotice).toHaveBeenCalledOnce();
    expect(
      broker
        .getHookAudit({ limit: 100 })
        .records.slice(-3)
        .map((record) => record.stage)
    ).toEqual(['decision', 'dispatch', 'result']);
  });
});
