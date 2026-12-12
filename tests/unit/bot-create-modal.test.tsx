import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotCreateModal } from '../../src/modules/bot-shell/components/BotCreateModal';
import { defaultObjectCompanion } from '../../src/modules/bot-shell/model/botAppearance';
import { BotGlassModal } from '../../src/modules/bot-shell/components/BotGlassModal';
import type { BotModelState } from '../../src/modules/bot-shell/model/types';

const modelState: BotModelState = {
  catalog: {
    profile: null,
    current: null,
    sessionCurrent: null,
    deferred: null,
    refreshedAt: '2026-11-28',
    providers: [
      {
        slug: 'local',
        name: 'Local',
        source: 'local',
        configured: true,
        authenticated: true,
        available: true,
        current: false,
        userDefined: false,
        authKind: 'local',
        warning: null,
        models: [
          {
            provider: 'local',
            model: 'draft-model',
            name: 'Draft model',
            featured: false,
            supportsFast: false,
            supportsReasoning: false,
            contextWindow: null,
            inputPrice: null,
            outputPrice: null,
            warning: null,
          },
        ],
      },
    ],
  },
  selection: null,
  loading: false,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
};

const input = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const fill = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });
function mount(onCreate = vi.fn(async () => true), onClose = vi.fn()) {
  const view = render(
    <BotCreateModal
      language="en"
      onCreate={onCreate}
      onClose={onClose}
      creating={false}
      modelState={modelState}
    />
  );
  return { ...view, onCreate, onClose };
}
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Bot creation modal', () => {
  it.each(['en', 'zh'] as const)(
    'creates a %s Bot with only the required English slug',
    async (language) => {
      const onCreate = vi.fn(async (_input: unknown) => true);
      render(
        <BotCreateModal
          language={language}
          onCreate={onCreate}
          onClose={vi.fn()}
          creating={false}
          modelState={modelState}
        />
      );
      const display = input(language === 'zh' ? '备注名称（支持中文）' : 'Display name (optional)');
      expect(display.required).toBe(false);
      expect(input('Bot ID').required).toBe(true);
      fill('Bot ID', 'research-team');
      expect(
        document
          .querySelector('.bot-create-preview [data-object-companion]')
          ?.getAttribute('data-object-companion')
      ).toBe(defaultObjectCompanion('research-team'));
      fireEvent.submit(input('Bot ID').closest('form')!);
      await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
      expect(onCreate.mock.calls[0][0]).toMatchObject({ name: 'research-team' });
      expect(onCreate.mock.calls[0][0]).not.toHaveProperty('appearance');
      expect(onCreate.mock.calls[0][0]).not.toHaveProperty('displayName');
    }
  );

  it('previews an explicit object across ID edits and can return to the assigned companion', async () => {
    const { onCreate } = mount();
    fill('Bot ID', 'first-teammate');
    const objects = within(screen.getByRole('group', { name: 'Objects' }));
    fireEvent.click(objects.getByRole('button', { name: 'Paper Boat' }));
    fill('Bot ID', 'second-teammate');
    const current = () =>
      screen
        .getByRole('dialog')
        .querySelector('.bot-create-preview [data-object-companion]')
        ?.getAttribute('data-object-companion');
    expect(current()).toBe('paper-boat');
    fireEvent.click(screen.getByRole('button', { name: 'Use default companion' }));
    expect(current()).toBe(defaultObjectCompanion('second-teammate'));
    fireEvent.click(objects.getByRole('button', { name: 'Crescent Moon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          appearance: expect.objectContaining({ persona: 'sky-moon' }),
        })
      )
    );
  });

  it('keeps generated IDs within the native limit and avoids the reserved default profile', () => {
    mount();
    fill('Display name (optional)', 'A'.repeat(80));
    expect(input('Bot ID').value.length).toBeLessThanOrEqual(64);
    fill('Display name (optional)', 'Default');
    expect(input('Bot ID').value).not.toBe('default');
    expect(input('Bot ID').value).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
  });

  it.each(['default', 'a'.repeat(65)])(
    'rejects a manually entered native-invalid ID: %s',
    (slug) => {
      const { onCreate } = mount();
      fill('Display name (optional)', 'My Bot');
      fill('Bot ID', slug);
      fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
      expect(onCreate).not.toHaveBeenCalled();
      expect(input('Bot ID').getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('alert').textContent).toMatch(/64|reserved/i);
    }
  );
  it('generates a valid stable ASCII ID for Chinese names and keeps a manually edited ID', () => {
    mount();
    fill('Display name (optional)', '研发助手 🧑‍💻');
    const generated = input('Bot ID').value;
    expect(generated).toMatch(/^bot-[a-z0-9]+$/);
    fill('Display name (optional)', 'Another name');
    expect(input('Bot ID').value).toBe('another-name');
    fill('Display name (optional)', '研发助手 🧑‍💻');
    expect(input('Bot ID').value).toBe(generated);
    fill('Bot ID', 'my_custom-bot');
    fill('Display name (optional)', '新的中文名称');
    expect(input('Bot ID').value).toBe('my_custom-bot');
  });

  it('fills descriptions and SOUL drafts from every role preset and clears them for Blank', () => {
    mount();
    const descriptions = new Set<string>();
    for (const name of ['Coder', 'Researcher', 'Writer', 'Ops']) {
      const preset = screen.getByRole('button', { name, exact: true });
      fireEvent.click(preset);
      expect(preset.getAttribute('aria-pressed')).toBe('true');
      expect(input('Description').value.trim().length).toBeGreaterThan(10);
      expect(input('SOUL.md').value.trim().length).toBeGreaterThan(20);
      descriptions.add(input('Description').value);
    }
    expect(descriptions.size).toBe(4);
    fireEvent.click(screen.getByRole('button', { name: 'Blank', exact: true }));
    expect(input('Description').value).toBe('');
    expect(input('SOUL.md').value).toBe('');
  });

  it('submits detailed model and identity drafts without writing appearance storage', async () => {
    const { onCreate, onClose } = mount();
    fill('Display name (optional)', '  调研 助手 🔍  ');
    fill('Bot ID', 'research-team');
    fill('Description', '  Research sources  ');
    fill('SOUL.md', 'Be precise.\nCite primary sources.');
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Objects' })).getByRole('button', {
        name: 'Star',
        exact: true,
      })
    );
    expect(screen.queryByRole('group', { name: 'Shape' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Color' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), {
      target: { value: JSON.stringify(['local', 'draft-model']) },
    });
    expect(window.localStorage.getItem('oria:bot-appearance:v1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith({
      name: 'research-team',
      displayName: '调研 助手 🔍',
      description: 'Research sources',
      soul: 'Be precise.\nCite primary sources.',
      provider: 'local',
      model: 'draft-model',
      appearance: { persona: 'sky-star' },
      backend: { engine: 'oriaCore' },
    });
    expect(window.localStorage.getItem('oria:bot-appearance:v1')).toBeNull();
  });

  it('accepts image Data URLs and rejects non-images and uploads over 256KB', async () => {
    const { onCreate } = mount();
    fill('Display name (optional)', 'Photo Bot');
    const upload = screen.getByLabelText('Upload photo', { selector: 'input' });
    fireEvent.change(upload, {
      target: { files: [new File(['text'], 'x.txt', { type: 'text/plain' })] },
    });
    expect(screen.getByRole('alert').textContent).toMatch(/image file/i);
    fireEvent.change(upload, {
      target: {
        files: [new File([new Uint8Array(256 * 1024 + 1)], 'x.png', { type: 'image/png' })],
      },
    });
    expect(screen.getByRole('alert').textContent).toMatch(/256KB/);
    fireEvent.change(upload, {
      target: { files: [new File(['photo'], 'x.png', { type: 'image/png' })] },
    });
    await screen.findByRole('img', { name: 'Photo Bot' });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          appearance: expect.objectContaining({ photoDataUrl: 'data:image/png;base64,cGhvdG8=' }),
        })
      )
    );
  });

  it('validates the required English slug before creation', () => {
    const { onCreate } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    expect(screen.getByRole('alert').textContent).toMatch(/lowercase|reserved/i);
    fill('Display name (optional)', 'A name');
    fill('Bot ID', 'Invalid Slug');
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    expect(screen.getByRole('alert').textContent).toMatch(/lowercase/i);
    expect(input('Bot ID').getAttribute('aria-invalid')).toBe('true');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('preserves failed drafts for retry and prevents duplicate in-flight creation', async () => {
    let finish!: (value: boolean) => void;
    const onCreate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { onClose } = mount(onCreate);
    fill('Display name (optional)', 'Retry Bot');
    fill('SOUL.md', 'Keep this draft');
    const form = screen.getByRole('button', { name: 'Create Bot', exact: true }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onCreate).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish(false));
    expect(screen.getByRole('alert').textContent).toMatch(/could not create/i);
    expect(input('SOUL.md').value).toBe('Keep this draft');
    fireEvent.submit(form);
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.submit(form);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('keeps rejected requests reviewable and lets the user dismiss the error', async () => {
    const onCreate = vi.fn(async () => {
      throw new Error('Profile already exists');
    });
    const { onClose } = mount(onCreate);
    fill('Display name (optional)', 'Existing');
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    expect((await screen.findByRole('alert')).textContent).toBe('Profile already exists');
    expect(input('Display name (optional)').value).toBe('Existing');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('localizes role presets and accepts Chinese display names', () => {
    render(
      <BotCreateModal
        language="zh"
        onCreate={vi.fn(async () => true)}
        onClose={vi.fn()}
        creating={false}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '研发助手', exact: true }));
    fill('备注名称（支持中文）', '研发小组');
    expect(input('Bot ID').value).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
    expect(input('描述').value).not.toBe('');
    expect(screen.getByRole('button', { name: '创建 Bot', exact: true })).toBeTruthy();
  });

  it('loads creation model options from runtime when no catalog was passed', async () => {
    const runtimeList = vi.fn(async () => modelState.catalog!);
    const legacyList = vi.fn(async () => modelState.catalog!);
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: { listModelOptions: runtimeList },
      oriaCore: { listModelOptions: legacyList },
    });
    render(
      <BotCreateModal
        language="en"
        creating={false}
        onClose={vi.fn()}
        onCreate={vi.fn(async () => true)}
        modelState={{
          ...modelState,
          catalog: null,
          selection: { provider: 'local', model: 'draft-model' },
        }}
      />
    );
    await screen.findByRole('option', { name: 'Draft model' });
    expect(runtimeList).toHaveBeenCalledWith({ profile: null });
    expect(legacyList).not.toHaveBeenCalled();
    expect((screen.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('');
  });

  it('prefers a provided catalog over a late fallback response', async () => {
    let finish!: (value: BotModelState['catalog']) => void;
    const list = vi.fn(
      () =>
        new Promise<BotModelState['catalog']>((resolve) => {
          finish = resolve;
        })
    );
    vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions: list } });
    const props = {
      language: 'en' as const,
      creating: false,
      onClose: vi.fn(),
      onCreate: vi.fn(async () => true),
    };
    const view = render(<BotCreateModal {...props} />);
    await waitFor(() => expect(list).toHaveBeenCalledWith({ profile: null }));
    view.rerender(<BotCreateModal {...props} modelState={modelState} />);
    await act(async () => finish({ ...modelState.catalog!, providers: [] }));
    expect(screen.getByRole('option', { name: 'Draft model' })).toBeTruthy();
  });

  it('shows a localized model-loading failure and retries through the legacy bridge', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(modelState.catalog);
    vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions: list } });
    render(
      <BotCreateModal
        language="zh"
        creating={false}
        onClose={vi.fn()}
        onCreate={vi.fn(async () => true)}
      />
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/无法加载模型/);
    fireEvent.click(screen.getByRole('button', { name: '重试加载模型' }));
    await screen.findByRole('option', { name: 'Draft model' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('shared glass modal', () => {
  it('focuses the intended field, traps focus, and restores its opener in StrictMode', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(
      <StrictMode>
        <BotGlassModal title="Create" onClose={vi.fn()}>
          <input aria-label="First" data-modal-autofocus />
          <button type="button">Last</button>
        </BotGlassModal>
      </StrictMode>
    );
    const dialog = screen.getByRole('dialog', { name: 'Create' });
    expect(document.activeElement).toBe(within(dialog).getByRole('textbox'));
    const close = within(dialog).getByRole('button', { name: 'Close', exact: true });
    const last = within(dialog).getByRole('button', { name: 'Last' });
    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    opener.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('dismisses on Escape and direct backdrop clicks, and protects busy requests', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <BotGlassModal title="Create" onClose={onClose}>
        <p>Body</p>
      </BotGlassModal>
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    rerender(
      <BotGlassModal title="Create" onClose={onClose} busy>
        <p>Body</p>
      </BotGlassModal>
    );
    fireEvent.click(dialog.parentElement!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('supports the alertdialog role for shared destructive confirmations', () => {
    render(
      <BotGlassModal title="Delete Bot?" role="alertdialog" onClose={vi.fn()}>
        <p>Confirm deletion.</p>
      </BotGlassModal>
    );
    expect(
      screen.getByRole('alertdialog', { name: 'Delete Bot?' }).getAttribute('aria-modal')
    ).toBe('true');
  });
});
