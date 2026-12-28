import { ConnectorStorefrontSection } from '../../src/widgets/settings-shell/ui/ConnectorStorefrontSection';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { RpeVersionPanel } from '../../src/widgets/settings-shell/ui/RpeVersionPanel';
import type {
  RpeBuild,
  RpeComponentState,
  RpeComponentAction,
} from '@electron/shared/rpe-workflow';

const build = (over: Partial<RpeBuild> = {}): RpeBuild => ({
  version: '2.4.1',
  revision: 'abc1234def567890',
  sha256: 'hash-current',
  track: 'bundled',
  notes: '',
  ...over,
});

const state = (over: Partial<RpeComponentState> = {}): RpeComponentState => ({
  current: build(),
  previous: null,
  available: [],
  channel: 'verified',
  pinned: false,
  autoCheck: true,
  checkedAt: null,
  upstream: null,
  notice: false,
  phase: 'idle',
  percent: null,
  problem: null,
  ...over,
});

const panel = (over: Partial<RpeComponentState> = {}, zh = false) => {
  const run = vi.fn<(action: RpeComponentAction) => void>();
  render(<RpeVersionPanel zh={zh} state={state(over)} run={run} />);
  return { run };
};

describe('RpeVersionPanel', () => {
  it('shows the default idle panel with current build details', () => {
    panel();
    expect(screen.getByText('Runtime build 2.4.1')).toBeInTheDocument();
    expect(screen.getByText(/Source bundled/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/Compatible builds/)).toBeNull();
  });

  it('advances the channel selection from the settings drawer', () => {
    const { run } = panel();
    const details = screen.getByText('Version management').closest('details')!;
    const select = within(details).getByRole('combobox');
    expect(select).toHaveValue('verified');
    fireEvent.change(select, { target: { value: 'preview' } });
    expect(run).toHaveBeenCalledWith({ type: 'channel', channel: 'preview' });
    fireEvent.change(select, { target: { value: 'upstream' } });
    expect(run).toHaveBeenCalledWith({ type: 'channel', channel: 'upstream' });
  });

  it('toggles the pin switch and blocks installs and restores while pinned', () => {
    const { run } = panel({
      pinned: true,
      available: [build({ version: '2.5.0', sha256: 'hash-next', track: 'verified' })],
    });
    const pin = screen.getByRole('switch', { name: 'Pin this version' });
    expect(pin).toBeChecked();
    fireEvent.click(pin);
    expect(run).toHaveBeenLastCalledWith({ type: 'pin', value: false });

    const available = screen.getByText('Compatible builds').parentElement!;
    const install = within(available).getByRole('button', { name: 'Install and restart RPE' });
    expect(install).toBeDisabled();
    const details = screen.getByText('Version management').closest('details')!;
    expect(within(details).getByRole('button', { name: 'Restore bundled version' })).toBeDisabled();
    expect(within(details).getByRole('button', { name: 'Import .oria-rpe' })).toBeDisabled();
  });

  it('dismisses the new-build notice', () => {
    const { run } = panel({ notice: true });
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    fireEvent.click(dismiss);
    expect(run).toHaveBeenCalledWith({ type: 'dismiss' });
  });

  it('falls back to the bundled runtime without rollback or restore', () => {
    const { run } = panel();
    const details = screen.getByText('Version management').closest('details')!;
    const rollback = within(details).getByRole('button', { name: 'Use previous version' });
    expect(rollback).toBeDisabled();
    fireEvent.click(rollback);
    expect(run).not.toHaveBeenCalled();
    expect(within(details).getByRole('button', { name: 'Restore bundled version' })).toBeDisabled();
  });

  it('marks the current version as installed and offers the same upstream release note', () => {
    panel({
      upstream: '2.4.1',
      available: [
        build({
          version: '2.5.0',
          sha256: 'hash-next',
          track: 'verified',
          revision: 'ff00112233445566',
        }),
        build({ version: '2.4.1', sha256: 'hash-current', track: 'verified' }),
      ],
    });
    expect(screen.getByText(/Same release number\. Builds may differ\./)).toBeInTheDocument();
    const rows = screen.getAllByRole('button', { name: 'Install and restart RPE' });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBeEnabled();
    expect(rows[1]).toBeDisabled();
    expect(screen.getByText('installed')).toBeInTheDocument();
    expect(screen.getByText('newest')).toBeInTheDocument();
  });

  it('reports the offline problem and blocks the check while a phase runs', () => {
    const { run } = panel({ problem: 'offline', phase: 'checking', percent: 42 });
    expect(screen.getByRole('status')).toHaveTextContent(
      'We are offline so the check could not reach the server'
    );
    const check = screen.getByRole('button', { name: 'Checking' });
    expect(check).toBeDisabled();
    fireEvent.click(check);
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText('Progress 42%')).toBeInTheDocument();
  });

  it('renders the English locale for development builds without unsafe markup', () => {
    panel({ problem: 'development' });
    const message = screen.getByText(/Development builds are read only in this app/);
    expect(message).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(message.innerHTML).not.toContain('<');
  });

  it('shows Chinese labels for the runtime panel controls', () => {
    panel({}, true);
    expect(screen.getByText('运行版本 2.4.1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '检查更新' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '稍后再说' })).toBeNull();
    expect(screen.getByText('就绪')).toBeInTheDocument();
  });
});
it('opens the real connector details and dispatches only the signed build ID', async () => {
  const next = build({
    track: 'verified',
    sha256: 'a'.repeat(64),
    version: '2.5.0',
    notes: '<script>no()</script>',
  });
  let view = state({ available: [next], notice: true });
  const component = vi.fn(async (action: RpeComponentAction) => {
    if (action.type === 'install') view = state({ current: next, previous: view.current });
    return view;
  });
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: {
      component,
      getStatus: async () => ({
        available: true,
        enabled: true,
        rpeHostVersion: view.current.version,
      }),
    },
  });
  try {
    render(<ConnectorStorefrontSection language="zh" labels={{}} />);
    const cards = await screen.findAllByRole('button', { name: /RPE.Harness/ });
    fireEvent.click(cards[cards.length - 1]);
    const drawer = within(await screen.findByRole('dialog', { name: 'RPE-Harness' }));
    expect(await drawer.findByText(next.notes)).toBeInTheDocument();
    fireEvent.click(drawer.getByRole('button', { name: '安装并重启 RPE' }));
    expect(await drawer.findByText('运行版本 2.5.0')).toBeInTheDocument();
    expect(component).toHaveBeenLastCalledWith({ type: 'install', sha256: next.sha256 });
  } finally {
    vi.unstubAllGlobals();
  }
});
