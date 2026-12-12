import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listDreamSparks, runDreamConsolidation } from '../../electron/modules/memory/dream';
import { listVaultNotes, saveVaultNote } from '../../electron/modules/memory/vault';
import { createProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import type { CompanionScreenStatus } from '../../electron/shared/companion-screen';
import {
  clearCompanionScreenCache,
  useCompanionScreen,
} from '../../src/modules/bot-shell/hooks/useCompanionScreen';
import { ProposalPreviewModal } from '../../src/shared/ui/ProposalPreviewModal';

vi.mock('electron', () => ({ app: undefined }));

afterEach(() => {
  cleanup();
  clearCompanionScreenCache();
  delete window.electronAPI;
  vi.restoreAllMocks();
});

describe('Dream and proposal persistence', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'oria-wave-l9-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('preserves Phase 1 when the sparks sidecar is malformed and the model times out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await writeFile(join(root, '_sparks.json'), '[broken');
    for (const category of ['project', 'preference'] as const) {
      await saveVaultNote(root, {
        userCreated: true,
        title: category,
        category,
        body: `Installer signature checksum for ${category}.`,
      });
    }
    const complete = vi.fn().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));

    await expect(
      runDreamConsolidation(root, 'en', undefined, { mode: 'light-model', complete })
    ).resolves.toMatchObject({
      ok: true,
      generationError: 'model-call',
      scannedNotes: 2,
      newLinksAdded: 2,
      sparksGenerated: 0,
      sparks: [],
    });
    expect(complete).toHaveBeenCalledOnce();
    expect((await listVaultNotes(root)).edges).toHaveLength(2);
    await expect(listDreamSparks(root)).resolves.toEqual([]);
    await expect(listDreamSparks(root, { reportUnreadable: true })).rejects.toThrow(
      'Could not read'
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('_sparks.json'));
  });

  it('ignores non-array sidecars and keeps valid sparks from mixed arrays', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sidecar = join(root, '_sparks.json');
    await writeFile(sidecar, '{}');
    await expect(listDreamSparks(root)).resolves.toEqual([]);
    await expect(listDreamSparks(root, { reportUnreadable: true })).rejects.toThrow(
      'Could not read'
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('_sparks.json'));

    const spark = {
      id: 'checksum',
      title: 'Verify the checksum',
      insight: 'The verification report can include the installer checksum.',
      linkedNodeIds: ['project', 'preference'],
      actionPrompt: 'Add the checksum to the release notes.',
      confidence: 0.9,
      createdAt: '2026-12-08T00:00:00.000Z',
      dismissed: false,
      mode: 'light-model',
    };
    await writeFile(sidecar, JSON.stringify([null, spark, { ...spark, confidence: 2 }]));
    await expect(listDreamSparks(root)).resolves.toEqual([spark]);
  });

  it('preserves the applied proposal when another decision arrives', async () => {
    const ledger = createProposalLedgerService({ rootPath: root });
    const { id } = await ledger.recordProposal({
      sessionId: 'session',
      kind: 'skill',
      name: 'Release checklist',
      content: 'Verify the installer signature.',
    });
    await ledger.decideProposal(id, 'approved');
    const applied = await ledger.applyProposal(id);
    expect(applied.status).toBe('applied');
    await expect(
      ledger.decideProposal(id, 'rejected', { comments: 'Stale review' })
    ).resolves.toEqual(applied);
    await expect(ledger.decideProposal(id, 'approved')).resolves.toEqual(applied);
    await expect(ledger.getProposal(id)).resolves.toEqual(applied);
  });
});

it('shows the custom confirmation label in the proposal preview', () => {
  const onProceed = vi.fn();
  render(
    <ProposalPreviewModal
      proposal={{ title: 'Release plan', content: 'Verify the installer.' }}
      language="en"
      confirmLabel="Confirm plan"
      onSelectOption={vi.fn()}
      onClose={vi.fn()}
      onProceed={onProceed}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Confirm plan' }));
  expect(onProceed).toHaveBeenCalledOnce();
});

it('checks live tunnel ownership before showing a previously connected endpoint', async () => {
  const firstHost: CompanionScreenStatus = {
    state: 'connected',
    host: 'first',
    remoteOs: 'linux',
    wsUrl: `ws://127.0.0.1:5901/${'a'.repeat(32)}`,
    vncPassword: null,
  };
  const secondHost: CompanionScreenStatus = { ...firstHost, host: 'second' };
  const status = vi.fn<() => Promise<CompanionScreenStatus>>().mockResolvedValue(firstHost);
  window.electronAPI = { sandbox: { companionScreenStatus: status } } as unknown as ElectronAPI;

  const first = renderHook(() => useCompanionScreen({ host: 'first' }));
  await waitFor(() => expect(first.result.current.status).toEqual(firstHost));
  first.unmount();

  status.mockResolvedValue(secondHost);
  const remounted = renderHook(() => useCompanionScreen({ host: 'first' }));
  expect(remounted.result.current.status.state).toBe('checking');
  await waitFor(() => expect(remounted.result.current.status.state).toBe('disconnected'));
  expect(remounted.result.current.tunnelIdle).toBe(false);
  expect(remounted.result.current.failure).toBeNull();
});
