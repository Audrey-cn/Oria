import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PermissionSettingsSection } from '../../src/features/permission-settings/ui/PermissionSettingsSection';
import { ArchivedConversationManager } from '../../src/features/settings-maintenance/ui/ArchivedConversationManager';
import { DataSettingsSection } from '../../src/features/settings-maintenance/ui/DataSettingsSection';
import type { ChatSession } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

const settings = {
  language: 'en',
  runMode: 'standard',
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300_000, sandboxMode: true },
} as AppSettings;

const archivedSession: ChatSession = {
  id: 'archived-1',
  title: 'Keep confirmations intact',
  description: '',
  updatedAt: new Date('2026-07-23T00:00:00.000Z'),
  archivedAt: new Date('2026-07-23T00:00:00.000Z'),
  messages: [],
  mode: 'auto',
};

describe('Settings release-ready controls', () => {
  it('hides device authentication while preserving confirmed data actions', () => {
    const html = renderToStaticMarkup(<DataSettingsSection settings={settings} t={i18n.en} />);
    const archivedHtml = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={settings}
        t={i18n.en}
        archivedSessions={[archivedSession]}
        onDeleteArchivedSession={vi.fn()}
      />
    );
    const source = readFileSync(
      'src/features/settings-maintenance/ui/DataSettingsSection.tsx',
      'utf8'
    );
    const archivedManagerSource = readFileSync(
      'src/features/settings-maintenance/ui/ArchivedConversationManager.tsx',
      'utf8'
    );

    expect(html).not.toContain('Device Authentication');
    expect(html).not.toContain('Generate Key');
    expect(html).not.toContain('Rotate Key');
    expect(html).not.toContain('data-settings-dangerous-action="delete-archived-thread"');
    expect(archivedHtml).toContain('data-settings-dangerous-action="delete-archived-thread"');
    expect(source).not.toMatch(/\bDeviceKeyInfo\b/);
    expect(source).not.toMatch(/electronAPI\?\.deviceKey/);
    expect(source).toContain('runConfirmedAction');
    expect(source).not.toContain('onDeleteArchivedSession');
    expect(archivedManagerSource).toContain('const deleteArchived = useCallback');
    expect(archivedManagerSource).toContain('runConfirmedAction');
  });

  it('shows only permission controls backed by runtime behavior', () => {
    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings} t={i18n.en} />
    );
    const source = readFileSync(
      'src/features/permission-settings/ui/PermissionSettingsSection.tsx',
      'utf8'
    );

    expect(html).toContain('Default security policy for new conversations');
    expect(html).toContain('Balanced');
    expect(html).toContain('Full Auto');
    expect(html).toContain('Strict');
    expect(html).not.toContain('Worktree isolation');
    expect(html).not.toContain('Sandboxed execution');
    expect(html).not.toContain('URL Origin Approval');
    expect(html).not.toContain('Download Approval');
    expect(source).not.toContain('settings.worktreeIsolation');
    expect(source).not.toContain('settings.commandExecutorConfig.sandboxMode');
    expect(source).not.toContain('settings.urlApprovalMode');
    expect(source).not.toContain('settings.downloadApprovalMode');
    expect(source).not.toMatch(/WorkerDangerousToolSection|workerDangerousToolPolicy|allowlist/i);
    expect(html).not.toContain('data-permission-grants-loading');
    expect(html).not.toContain('Persistent grants');
    expect(html).not.toContain('No handler registered');
    expect(source).not.toContain('listPermissionGrants');
    expect(source).not.toContain('revokePermissionGrant');
  });

  it('announces selectable RunMode cards as grouped pressed controls', () => {
    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings} t={i18n.en} />
    );

    expect(html).toContain(
      'role="group" aria-label="Default security policy for new conversations"'
    );
    expect(html.match(/aria-pressed="(?:true|false)"/g)).toHaveLength(3);
  });

  it('renders RunMode cards without legacy guardian or workspace selectors', () => {
    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings} t={i18n.en} />
    );

    expect(html).not.toContain('Guardian mode');
    expect(html).not.toContain('Agent execution mode');
  });
});
