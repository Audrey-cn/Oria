import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnginesRoutingSettingsSection } from '../../src/widgets/settings-shell/ui/EnginesRoutingSettingsSection';
import type { CliRoutingPolicy } from '../../src/types/electron-api-features';

const model = (provider: string, id: string) => ({ provider, model: id, name: id });
const route = { engine: 'oria-core', model: 'default' } as const;

function setup() {
  let policy: CliRoutingPolicy = {
    routingEnabled: true,
    engines: {
      'codex-cli': { authMode: 'local-native' },
      'claude-code': { authMode: 'local-native' },
      'antigravity-cli': { authMode: 'local-native' },
      'grok-cli': { authMode: 'local-native' },
    },
    slots: {
      architecture: route,
      frontend: route,
      coding: route,
      docs: route,
      fast_utility: route,
    },
  };
  const save = vi.fn(async (value: CliRoutingPolicy) => {
    policy = value;
    return value;
  });
  const test = vi.fn(async () => ({ ok: true, latencyMs: 5, version: 'Grok 2.1' }));
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } });
  vi.stubGlobal('electronAPI', {
    cliAgentBot: {
      detect: async () => [
        { engine: 'grok-cli', available: true, version: 'Grok 2.1' },
        { engine: 'antigravity-cli', available: false },
        { engine: 'codex-cli', available: false },
        { engine: 'claude-code', available: true, version: 'Claude 2.1' },
      ],
      getRoutingPolicy: async () => policy,
      saveRoutingPolicy: save,
      testEngine: test,
    },
    oriaCore: {
      listModelOptions: async () => ({
        providers: [
          {
            name: 'Anthropic',
            slug: 'anthropic',
            configured: true,
            models: [model('anthropic', 'claude-sonnet')],
          },
          {
            name: 'xAI',
            slug: 'xai',
            configured: true,
            models: [model('xai', 'grok-4'), model('xai', 'grok-tts')],
          },
          {
            name: 'Google',
            slug: 'gemini',
            configured: false,
            models: [model('gemini', 'gemini-pro')],
          },
        ],
      }),
      saveAuxiliaryModel: vi.fn(),
    },
  });
  return { save, test, copy };
}

afterEach(() => vi.unstubAllGlobals());

describe('official engines and symmetric task routing', () => {
  it('shows ready engines, probes them in one click, and folds install commands into a disclosure', async () => {
    const { test, copy } = setup();
    render(<EnginesRoutingSettingsSection language="en" profile={null} view="engines" />);
    expect(await screen.findAllByText('Ready')).toHaveLength(2);
    expect(screen.getByText('Grok 2.1')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test Grok Build' }));
    expect(test).toHaveBeenCalledWith({ engine: 'grok-cli' });
    expect(await screen.findByText('Version check passed')).toBeInTheDocument();
    const disclosure = screen.getByText('More available local engines (2)').closest('details')!;
    expect(disclosure.open).toBe(false);
    fireEvent.click(screen.getByText('More available local engines (2)'));
    fireEvent.click(
      within(disclosure).getByRole('button', { name: 'Copy Antigravity CLI install command' })
    );
    expect(await within(disclosure).findByRole('status')).toHaveTextContent('Copied');
    expect(copy).toHaveBeenCalledWith(
      'curl -fsSL https://antigravity.google/cli/install.sh | bash'
    );
  });

  it('offers an engine and a filtered model pool in every row, and resets to the primary chat model', async () => {
    const { save } = setup();
    render(<EnginesRoutingSettingsSection language="en" profile={null} view="routing" />);
    const engine = await screen.findByRole('combobox', {
      name: 'Everyday coding & execution Engine',
    });
    const models = screen.getByRole('combobox', { name: 'Everyday coding & execution Model' });
    expect(screen.getAllByRole('combobox')).toHaveLength(10);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset defaults' })).toBeNull();
    expect(await within(engine).findByRole('option', { name: 'Grok Build' })).toBeInTheDocument();
    expect(Array.from((engine as HTMLSelectElement).options, ({ value }) => value)).toEqual([
      'oria-core',
      'claude-code',
      'grok-cli',
    ]);
    expect(
      within(models).getByRole('group', { name: 'Follow primary chat model (default)' })
    ).toBeInTheDocument();
    expect(
      await within(models).findByRole('option', { name: 'Anthropic · claude-sonnet' })
    ).toBeInTheDocument();
    expect(within(models).queryByRole('option', { name: /tts|gemini/ })).toBeNull();

    fireEvent.change(engine, { target: { value: 'grok-cli' } });
    expect(
      await within(models).findByRole('group', { name: 'Follow local configuration (default)' })
    ).toBeInTheDocument();
    expect(within(models).queryByRole('option', { name: /claude-sonnet/ })).toBeNull();
    const pool = within(models).getByRole('group', { name: 'Oria model pool' });
    expect(within(pool).getAllByRole('option')).toHaveLength(1);
    fireEvent.change(models, { target: { value: 'api:xai/grok-4' } });
    await waitFor(() =>
      expect(save.mock.lastCall?.[0].slots.coding).toEqual({
        engine: 'grok-cli',
        model: 'api:xai/grok-4',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset defaults' }));
    await waitFor(() => expect(engine).toHaveValue('oria-core'));
    expect(models).toHaveValue('default');
    expect(screen.getByText(/Oria automatically falls back to Oria Core/)).toBeInTheDocument();
  });
});
