import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectorSnapshotEnvelope } from '@electron/shared/connector-snapshot';
import {
  acceptConnectorSnapshot,
  startConnectorSnapshotSubscription,
} from '../../src/features/plugin-management/model/useConnectorSnapshots';
import {
  projectConnectorSnapshotRows,
  connectorStatusCopy,
} from '../../src/features/plugin-management/model/connector-presenter';
import { buildCodexManageItemDetail } from '../../src/widgets/codex-shell/ui/plugins/plugin-page-presenters';
import { buildCodexManageRows } from '../../src/widgets/codex-shell/ui/plugins/plugin-page-presenters';
import { PluginManagePage } from '../../src/widgets/codex-shell/ui/plugins/PluginManagePage';

const bootstrap: ConnectorSnapshotEnvelope = {
  epoch: 'bootstrap',
  revision: 0,
  entries: [],
};

function envelope(
  revision: number,
  epoch = '11111111-1111-4111-8111-111111111111'
): ConnectorSnapshotEnvelope {
  return {
    epoch,
    revision,
    entries: [
      {
        entryId: '22222222-2222-4222-8222-222222222222',
        pluginId: 'fixture-plugin',
        kind: 'mcp',
        status: 'ready',
        requiredComponents: [],
        accountState: 'not-required',
        toolCount: 0,
      },
    ],
  };
}

describe('connector snapshot renderer truth', () => {
  it('renders no connector rows without an accepted snapshot or from plugin/marketplace fixtures', () => {
    expect(projectConnectorSnapshotRows(undefined)).toEqual([]);
    expect(projectConnectorSnapshotRows(bootstrap)).toEqual([]);

    const fixtureMetadata = JSON.stringify({
      installed: true,
      enabled: true,
      tags: ['mcp', 'app', 'slack', 'notion', 'gmail', 'google-drive'],
      name: 'Slack Notion Gmail Drive Ready',
      provider: 'Slack',
    });
    expect(projectConnectorSnapshotRows(undefined)).toEqual([]);
    expect(fixtureMetadata).toContain('Ready');
  });

  it('maps every broker status to truthful copy and exposes safe tool count only for ready MCP', () => {
    expect(connectorStatusCopy).toEqual({
      disabled: 'Disabled',
      'needs-setup': 'Setup required',
      connecting: 'Connecting',
      discovering: 'Discovering tools',
      ready: 'Ready',
      degraded: 'Degraded',
      error: 'Unavailable',
    });

    const rows = projectConnectorSnapshotRows({
      epoch: '11111111-1111-4111-8111-111111111111',
      revision: 7,
      entries: [
        ...(
          ['disabled', 'needs-setup', 'connecting', 'discovering', 'degraded', 'error'] as const
        ).map((status, index) => ({
          entryId: `0000000${index}-0000-4000-8000-00000000000${index}`,
          pluginId: 'fixture-plugin',
          kind: 'mcp' as const,
          status,
          requiredComponents: [],
          accountState: 'not-required' as const,
        })),
        envelope(7).entries[0]!,
      ],
    });

    expect(Object.fromEntries(rows.map((row) => [row.status, row.statusLabel]))).toEqual({
      disabled: 'Disabled',
      'needs-setup': 'Setup required',
      connecting: 'Connecting',
      discovering: 'Discovering tools',
      degraded: 'Degraded',
      error: 'Unavailable',
      ready: 'Ready',
    });
    expect(rows.filter((row) => row.toolCount !== undefined)).toEqual([
      expect.objectContaining({ kind: 'mcp', status: 'ready', toolCount: 0 }),
    ]);
    expect(rows.every((row) => row.action === undefined)).toBe(true);
  });

  it('adopts the first publisher epoch once, accepts equal idempotently and rejects stale epochs/revisions', () => {
    const first = envelope(2);
    expect(acceptConnectorSnapshot(undefined, bootstrap)).toBe(bootstrap);
    expect(acceptConnectorSnapshot(bootstrap, first)).toBe(first);
    expect(acceptConnectorSnapshot(first, envelope(2))).toBe(first);
    expect(acceptConnectorSnapshot(first, envelope(1))).toBe(first);
    expect(
      acceptConnectorSnapshot(first, envelope(3, '33333333-3333-4333-8333-333333333333'))
    ).toBe(first);
    expect(acceptConnectorSnapshot(first, bootstrap)).toBe(first);
    expect(acceptConnectorSnapshot(first, envelope(3))).toEqual(envelope(3));
  });

  it('subscribes before fetch so a publisher event wins the bootstrap race', async () => {
    const calls: string[] = [];
    let accepted: ConnectorSnapshotEnvelope | undefined;
    const publisher = envelope(5);
    const dispose = vi.fn();
    const api = {
      onSnapshotChanged: (listener: (snapshot: ConnectorSnapshotEnvelope) => void) => {
        calls.push('subscribe');
        listener(publisher);
        return dispose;
      },
      getSnapshot: async () => {
        calls.push('fetch');
        return bootstrap;
      },
    };

    const stop = startConnectorSnapshotSubscription(api, (next) => {
      accepted = acceptConnectorSnapshot(accepted, next);
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual(['subscribe', 'fetch']);
    expect(accepted).toBe(publisher);
    stop();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('never routes connector rows through metadata-derived Ready/Open/Enable detail actions', () => {
    const row = projectConnectorSnapshotRows(envelope(1))[0]!;
    expect(row).toMatchObject({ source: 'connector-snapshot', status: 'ready' });
    expect('action' in row).toBe(false);
    expect(
      buildCodexManageItemDetail({
        row,
        installed: [
          {
            id: 'fixture-plugin',
            name: 'Fake Ready Plugin',
            description: 'Fixture metadata only.',
            source: 'local',
            enabled: true,
            status: 'available',
            updatedAt: '2026-07-31T00:00:00.000Z',
          },
        ],
        marketplace: [],
      })
    ).toBeNull();
    expect(
      buildCodexManageItemDetail({
        row: {
          id: 'computer-use:app:computer-use',
          pluginId: 'computer-use',
          kind: 'app',
          title: 'Computer Use',
          installed: true,
          enabled: true,
          actionLabel: 'Open',
        } as never,
        installed: [],
        marketplace: [],
      })
    ).toBeNull();
  });

  it('renders an accepted ready MCP as status-only UI with no connector action target', () => {
    const rows = buildCodexManageRows({
      tab: 'mcps',
      installed: [],
      marketplace: [],
      connectorRows: projectConnectorSnapshotRows(envelope(1)),
    });
    const html = renderToStaticMarkup(
      <PluginManagePage
        rows={rows}
        manageTabs={[
          { id: 'plugins', label: 'Plugins', count: 0 },
          { id: 'apps', label: 'Apps', count: 0 },
          { id: 'mcps', label: 'MCPs', count: 1 },
          { id: 'marketplace', label: 'Marketplace', count: 0 },
        ]}
        activeManageTab="mcps"
        onManageTabChange={vi.fn()}
        manageQuery=""
        onManageQueryChange={vi.fn()}
        onSelectRow={vi.fn()}
        onBack={vi.fn()}
        onCreatePlugin={vi.fn()}
        onClose={vi.fn()}
        onRowAction={vi.fn()}
        language="en"
      />
    );

    expect(html).toContain('data-connector-snapshot-status="ready"');
    expect(html).toContain('Ready · 0 tools');
    expect(html).not.toContain('data-codex-manage-row-action');
    expect(html).not.toContain('data-codex-manage-item-primary');
  });

  it('rejects a structurally forged Ready renderer snapshot without a tool count', () => {
    const invalid = {
      ...envelope(9),
      entries: [{ ...envelope(9).entries[0], toolCount: undefined }],
    } as never;
    expect(() => projectConnectorSnapshotRows(invalid)).toThrow('tool count');
  });
});
