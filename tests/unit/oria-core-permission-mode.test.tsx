// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';

import { PermissionModeSelector } from '../../src/modules/oria-shell/components/PermissionModeSelector';
import { FullAccessWarning } from '../../src/modules/oria-shell/components/FullAccessWarning';
import { useOriaCorePermissionMode } from '../../src/modules/oria-shell/hooks/useOriaCorePermissionMode';

function textContent(node: unknown): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  const children = (node as { children?: unknown[] }).children ?? [];
  return children.map(textContent).join('');
}

const modeState = {
  currentModeId: 'default' as const,
  availableModes: [
    { id: 'default' as const, name: 'Strict', description: 'Ask before edits.' },
    { id: 'accept_edits' as const, name: 'Standard', description: 'Smart approvals.' },
    { id: 'dont_ask' as const, name: 'Full access', description: 'Allow this session.' },
  ],
};

const renderSelector = async (props: Partial<ComponentProps<typeof PermissionModeSelector>>) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let renderer!: RenderedTree;
  await act(async () => {
    renderer = create(
      <PermissionModeSelector
        state={modeState}
        pending={false}
        language="zh"
        disabled={false}
        onSelect={vi.fn(async () => true)}
        {...props}
      />
    );
  });
  return renderer;
};

const click = async (renderer: RenderedTree, props: Record<string, unknown>) => {
  await act(async () => {
    renderer.root.findByProps(props).props.onClick();
  });
};

describe('PermissionModeSelector', () => {
  it.each(['left', 'right'] as const)(
    'anchors the permission menu on the %s',
    async (menuAlign) => {
      const renderer = await renderSelector({ menuAlign });
      await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
      expect(renderer.root.findByProps({ role: 'menu' }).props.className.split(' ')).toContain(
        `${menuAlign}-0`
      );
      await act(async () => renderer.unmount());
    }
  );

  it('keeps the compact trigger named when its open menu suppresses the tooltip', async () => {
    const renderer = await renderSelector({ iconOnly: true, language: 'en' });
    const selector = { 'data-oria-core-permission-mode-trigger': true };
    const trigger = renderer.root.findByProps(selector);

    expect(trigger.props.title).toBe('Ask for approval');
    await click(renderer, selector);
    expect(trigger.props['aria-expanded']).toBe(true);
    expect(trigger.props['aria-label']).toBe('Ask for approval');
    expect(trigger.props.title).toBeUndefined();
    await click(renderer, selector);
    expect(trigger.props.title).toBe('Ask for approval');
  });

  it('offers Full Auto only after the dedicated settings opt-in', async () => {
    const hidden = await renderSelector({ allowFullAutoMode: false });
    await click(hidden, { 'data-oria-core-permission-mode-trigger': true });
    expect(hidden.root.findAllByProps({ role: 'menuitemradio' })).toHaveLength(3);
    expect(
      hidden.root.findAllByProps({ 'data-oria-core-permission-mode': 'full-auto' })
    ).toHaveLength(0);
    const enabled = await renderSelector({ allowFullAutoMode: true });
    await click(enabled, { 'data-oria-core-permission-mode-trigger': true });
    expect(enabled.root.findAllByProps({ role: 'menuitemradio' })).toHaveLength(4);
    expect(
      textContent(enabled.root.findByProps({ 'data-oria-core-permission-mode': 'full-auto' }))
    ).toContain('全自动模式');
  });

  it('keeps an existing Full Auto session visible while its entry is disabled', async () => {
    const renderer = await renderSelector({
      allowFullAutoMode: false,
      state: { ...modeState, currentModeId: 'dont_ask', executionPolicy: 'full-auto' },
    });
    expect(
      textContent(renderer.root.findByProps({ 'data-oria-core-permission-mode-trigger': true }))
    ).toContain('全自动模式');
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
    expect(
      renderer.root.findByProps({ 'data-oria-core-permission-mode': 'dont_ask' }).props[
        'aria-checked'
      ]
    ).toBe(false);
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-permission-mode': 'full-auto' })
    ).toHaveLength(0);
  });

  it('writes Full Auto as a distinct policy without conflating it with Trusted', async () => {
    const onSelect = vi.fn(async () => true);
    const renderer = await renderSelector({ allowFullAutoMode: true, onSelect, language: 'en' });
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
    await click(renderer, { 'data-oria-core-permission-mode': 'full-auto' });
    expect(onSelect).not.toHaveBeenCalled();
    await click(renderer, { 'data-oria-core-full-access-confirm-submit': true });
    expect(onSelect).toHaveBeenCalledWith('dont_ask', 'full-auto');
  });

  it('mirrors Codex tier labels and the menu title (zh)', async () => {
    const renderer = await renderSelector({ language: 'zh' });

    // 触发按钮：default.shortLabel；tooltip = trigger.tooltip
    const trigger = renderer.root.findByProps({ 'data-oria-core-permission-mode-trigger': true });
    expect(textContent(trigger)).toContain('请求批准');
    expect(trigger.props.title).toBe('更改权限');

    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('应如何批准操作？'); // title（desktop 变体去品牌）
    expect(json).toContain('编辑外部文件和使用互联网时始终询问'); // default.description
    expect(json).toContain('帮我批准'); // guardianApproval.optionLabel
    expect(json).toContain('仅对检测到的风险操作请求批准'); // guardianApproval.description
    expect(json).toContain('完全访问权限'); // fullAccess.optionLabel
    expect(json).not.toContain('Strict'); // Hermes 后端名称不再上屏
    expect(renderer.root.findByProps({ role: 'menu' }).props['aria-label']).toBe(
      '应如何批准操作？'
    );
    const current = renderer.root.findByProps({ 'data-oria-core-permission-mode': 'default' });
    expect(current.props['aria-checked']).toBe(true);
    expect(current.props.disabled).toBe(true);
  });

  it('shows the fullAccess shortLabel on the trigger when full access is current (zh)', async () => {
    const renderer = await renderSelector({
      language: 'zh',
      state: { ...modeState, currentModeId: 'dont_ask' },
    });

    expect(
      textContent(renderer.root.findByProps({ 'data-oria-core-permission-mode-trigger': true }))
    ).toContain('完全访问'); // fullAccess.shortLabel（菜单内为 完全访问权限）
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
    expect(JSON.stringify(renderer.toJSON())).toContain('完全访问权限');
  });

  it('mirrors Codex tier labels (en)', async () => {
    const renderer = await renderSelector({ language: 'en' });

    expect(
      textContent(renderer.root.findByProps({ 'data-oria-core-permission-mode-trigger': true }))
    ).toContain('Ask for approval');
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('How should actions be approved?');
    expect(json).toContain('Approve for me');
    expect(json).toContain('Only ask for actions detected as potentially unsafe');
    expect(json).toContain('Full access');
  });

  it('commits exact selections and closes on success', async () => {
    const onSelect = vi.fn(async () => true);
    const renderer = await renderSelector({ onSelect });
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
    await click(renderer, { 'data-oria-core-permission-mode': 'accept_edits' });

    expect(onSelect).toHaveBeenCalledWith('accept_edits', 'balanced');
  });

  it('lets the user reload a missing mode without changing permissions', async () => {
    const onRetry = vi.fn(async () => true);
    const onSelect = vi.fn();
    const renderer = await renderSelector({ state: null, onRetry, onSelect });

    await click(renderer, { 'data-oria-core-permission-mode-unavailable': true });

    expect(onRetry).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows the loading label while pending and unavailable otherwise', async () => {
    const loading = await renderSelector({ state: null, pending: true });
    expect(textContent(loading.toJSON())).toContain('权限'); // loading.shortLabel

    const unavailable = await renderSelector({ state: null, pending: false });
    expect(textContent(unavailable.toJSON())).toContain('权限不可用');
    expect(
      unavailable.root.findByProps({ 'data-oria-core-permission-mode-unavailable': true })
    ).toBeTruthy();
  });
});

describe('PermissionModeSelector full access confirmation (C2-1)', () => {
  const openFullAccessTier = async (renderer: RenderedTree) => {
    await click(renderer, { 'data-oria-core-permission-mode-trigger': true });
    await click(renderer, { 'data-oria-core-permission-mode': 'dont_ask' });
  };

  const submitDialog = async (renderer: RenderedTree) => {
    // 激活路径与 e2e 一致：确认钮 onClick（form submit 的原生传播在 composer 画布内
    // 被截断、到不了 React 根委托，故产品改用点击激活 — e2e 实证）。
    await act(async () => {
      renderer.root
        .findByProps({ 'data-oria-core-full-access-confirm-submit': true })
        .props.onClick();
    });
  };

  it('opens the Codex fullAccessConfirm dialog instead of switching directly (zh)', async () => {
    const onSelect = vi.fn(async () => true);
    const renderer = await renderSelector({ onSelect });
    await openFullAccessTier(renderer);

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('要开启完整访问权限吗？'); // warningTitle
    expect(json).toContain(
      '可以在未经你许可的情况下运行命令、使用互联网，并在这台电脑上的任意位置创建和编辑文件。这包括但不限于：'
    ); // warningDescription（去品牌）
    expect(json).toContain('文件和文件夹'); // files.title
    expect(json).toContain('读取、创建、修改、上传或删除此计算机上任意位置的文件');
    expect(json).toContain('终端命令'); // terminal.title
    expect(json).toContain('运行命令、安装软件和更改系统设置');
    expect(json).toContain('互联网和已连接的应用'); // internet.title
    expect(json).toContain('访问网站、发送数据并使用已启用的插件');
    expect(json).toContain('你可以将其关闭。'); // riskDescriptionByModel 非 cyber 分支
    expect(json).toContain('了解更多');
    expect(json).toContain('确认'); // turnOnButton
    expect(json).toContain('取消'); // goBack
    expect(onSelect).not.toHaveBeenCalled();
    // Codex showDialogClose:!1 → 无标题栏关闭按钮
    expect(json).not.toContain('aria-label="Close"');
  });

  it('mirrors the same dialog copy (en)', async () => {
    const renderer = await renderSelector({ language: 'en' });
    await openFullAccessTier(renderer);

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('Turn on Full Access?');
    expect(json).toContain(
      'It will be able to run commands, use the internet, and create and edit files anywhere on this computer without your permission. This includes but is not limited to:'
    );
    expect(json).toContain('Files and folders');
    expect(json).toContain('Terminal commands');
    expect(json).toContain('Internet and connected apps');
    expect(json).toContain('You can turn this off.');
    expect(json).toContain('Confirm');
  });

  it('keeps full access review compact with one padding layer and usable retry actions', async () => {
    const onSelect = vi.fn(async () => false);
    const renderer = await renderSelector({ language: 'en', onSelect });
    await openFullAccessTier(renderer);

    const dialog = renderer.root.findByProps({ role: 'dialog' });
    const panelClasses = dialog.props.className.split(/\s+/);
    expect(panelClasses).toEqual(
      expect.arrayContaining(['w-[460px]', 'max-w-[92vw]', 'rounded-2xl'])
    );
    expect(panelClasses).not.toContain('w-full');

    const form = dialog.findByProps({ 'data-oria-core-full-access-confirm': true });
    expect(form.parent?.props.className.split(/\s+/)).toContain('p-5');
    expect(form.props.className).not.toMatch(/(?:^|\s)p(?:[xytrbl])?-/);
    expect(form.props.className.split(/\s+/)).toContain('text-sm');
    expect(form.findByType('h2').findByType('span').props.className.split(/\s+/)).toContain(
      'text-sm'
    );
    expect(
      form.findAll(
        (node) =>
          typeof node.type === 'string' &&
          (node.props.className ?? '').split(/\s+/).includes('text-base')
      )
    ).toHaveLength(0);
    expect(
      form.findAll(
        (node) =>
          node.type === 'div' && (node.props.className ?? '').split(/\s+/).includes('text-xs')
      )
    ).toHaveLength(3);

    const confirm = form.findByProps({ 'data-oria-core-full-access-confirm-submit': true });
    const cancel = form.findByProps({ 'data-oria-core-full-access-confirm-cancel': true });
    expect(confirm.props.type).toBe('button');
    expect(textContent(confirm)).toBe('Confirm');
    expect(textContent(cancel)).toBe('Cancel');
    expect(confirm.parent?.props.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['items-center', 'justify-end', 'gap-2'])
    );

    await submitDialog(renderer);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('dont_ask', 'trusted');
    expect(
      renderer.root.findByProps({ 'data-oria-core-full-access-confirm-submit': true }).props
        .disabled
    ).toBe(false);
    await click(renderer, { 'data-oria-core-full-access-confirm-cancel': true });
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
    await act(async () => renderer.unmount());
  });

  it('applies full access only after the dialog Confirm', async () => {
    const onSelect = vi.fn(async () => true);
    const renderer = await renderSelector({ onSelect });
    await openFullAccessTier(renderer);
    await submitDialog(renderer);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith('dont_ask', 'trusted');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('要开启完整访问权限吗？');
  });

  it('closes without switching when the dialog is cancelled', async () => {
    const onSelect = vi.fn(async () => true);
    const renderer = await renderSelector({ onSelect });
    await openFullAccessTier(renderer);
    await click(renderer, { 'data-oria-core-full-access-confirm-cancel': true });

    expect(onSelect).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer.toJSON())).not.toContain('要开启完整访问权限吗？');
  });

  it('keeps the dialog open when the switch fails', async () => {
    const onSelect = vi.fn(async (_modeId: string) => false);
    const renderer = await renderSelector({ onSelect });
    await openFullAccessTier(renderer);
    await submitDialog(renderer);

    expect(onSelect).toHaveBeenCalledWith('dont_ask', 'trusted');
    expect(JSON.stringify(renderer.toJSON())).toContain('要开启完整访问权限吗？');
  });
});

describe('FullAccessWarning', () => {
  const renderWarning = async (props: Partial<ComponentProps<typeof FullAccessWarning>>) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <FullAccessWarning
          fullAccess
          hasMessages
          userJustToggledFullAccess
          language="zh"
          sessionKey="session-1"
          {...props}
        />
      );
    });
    return renderer;
  };

  it('renders the Codex fullAccessWarning copy when full access is on (zh)', async () => {
    const renderer = await renderWarning({ language: 'zh' });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('完整访问权限已开启'); // fullAccessWarning.title
    expect(json).toContain('可未经批准编辑文件并联网运行命令');
    expect(json).not.toContain('了解更多');
    expect(json).toContain('关闭'); // dismiss
    expect(json).toContain('不再提示'); // dismissForever
  });

  it('renders the Codex fullAccessWarning copy (en)', async () => {
    const renderer = await renderWarning({ language: 'en' });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('Full access is on');
    expect(json).toContain('Files and online commands can be changed or run without approval.');
    expect(json).not.toContain('Learn more');
    expect(json).toContain('Dismiss');
    expect(json).toContain("Don't remind again");
  });

  it('hides when full access is off', async () => {
    const renderer = await renderWarning({ fullAccess: false, userJustToggledFullAccess: true });
    expect(() =>
      renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
  });

  it('stays quiet when opening a conversation with inherited full access', async () => {
    const renderer = await renderWarning({ hasMessages: true, userJustToggledFullAccess: false });
    expect(() =>
      renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
  });

  it('stays quiet on an empty conversation with inherited full access', async () => {
    const renderer = await renderWarning({ hasMessages: false, userJustToggledFullAccess: false });
    expect(() =>
      renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
  });

  it('warns when the user explicitly enables full access on an empty conversation', async () => {
    const renderer = await renderWarning({ hasMessages: false, userJustToggledFullAccess: true });
    expect(renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })).toBeTruthy();
  });

  it('persists the thirty-day dismissal globally across sessions and mounts', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });
    const renderer = await renderWarning({});
    await act(async () => {
      renderer.root
        .findByProps({ 'data-oria-core-full-access-warning-dismiss-30-days': true })
        .props.onClick();
    });
    expect(() =>
      renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
    expect(store.has('oria:full-access-warning-dismissed-until:v1')).toBe(true);

    const remounted = await renderWarning({});
    expect(() =>
      remounted.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
    await act(async () => {
      remounted.update(
        <FullAccessWarning fullAccess hasMessages language="zh" sessionKey="session-2" />
      );
    });
    expect(() =>
      remounted.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
    vi.unstubAllGlobals();
  });

  it('honors an active legacy dismissal after an explicit toggle', async () => {
    const store = new Map([
      ['new-cc:full-access-warning-dismissed-until:v1', String(Date.now() + 60_000)],
    ]);
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
    });
    try {
      const renderer = await renderWarning({ hasMessages: false, userJustToggledFullAccess: true });
      expect(() =>
        renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
      ).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the warning again after a stored dismissal expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new Map<string, string>([
      ['new-cc:full-access-warning-dismissed-until:v1', String(Date.now() - 1)],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });
    const renderer = await renderWarning({});
    expect(renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })).toBeTruthy();
    await act(async () => {
      renderer.root
        .findByProps({ 'data-oria-core-full-access-warning-dismiss-30-days': true })
        .props.onClick();
    });
    expect(() =>
      renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })
    ).toThrow();
    expect(Number(store.get('oria:full-access-warning-dismissed-until:v1'))).toBeGreaterThan(
      Date.now()
    );
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('treats invalid dismissal storage as active', async () => {
    const store = new Map<string, string>([
      ['new-cc:full-access-warning-dismissed-until:v1', 'not-a-timestamp'],
    ]);
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
    });
    const renderer = await renderWarning({});
    expect(renderer.root.findByProps({ 'data-oria-core-full-access-warning': true })).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe('useOriaCorePermissionMode', () => {
  function Probe({ sessionId, draftId }: { sessionId: string | null; draftId?: string }) {
    latest = useOriaCorePermissionMode(
      sessionId,
      vi.fn(),
      draftId ? { runMode: 'free', turnRunning: false, draftId } : undefined
    );
    return null;
  }

  let latest: ReturnType<typeof useOriaCorePermissionMode> | null = null;

  it('tracks an explicit full access selection only for the current draft', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<Probe sessionId={null} draftId="draft-1" />);
    });
    expect(latest!.state?.currentModeId).toBe('dont_ask');
    expect(latest!.userJustToggledFullAccess).toBe(false);

    await act(async () => {
      await latest!.setMode('default', 'strict');
      await latest!.setMode('dont_ask', 'trusted');
    });
    expect(latest!.userJustToggledFullAccess).toBe(true);

    await act(async () => {
      renderer.update(<Probe sessionId={null} draftId="draft-2" />);
    });
    expect(latest!.state?.currentModeId).toBe('dont_ask');
    expect(latest!.userJustToggledFullAccess).toBe(false);
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('loads and sets modes through the narrow Hermes API for the active public session', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const setPermissionMode = vi.fn(async ({ modeId }) => ({
      ...modeState,
      currentModeId: modeId,
    }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          getPermissionMode: vi.fn(async () => modeState),
          setPermissionMode,
        },
      },
    });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<Probe sessionId="live-1" />);
    });
    await act(async () => {
      await latest!.refresh();
    });
    await act(async () => {
      await latest!.setMode('accept_edits');
    });

    expect(window.electronAPI.oriaCore.getPermissionMode).toHaveBeenCalledWith({
      sessionId: 'live-1',
    });
    expect(setPermissionMode).toHaveBeenCalledWith({
      sessionId: 'live-1',
      modeId: 'accept_edits',
    });
    expect(latest!.state?.currentModeId).toBe('accept_edits');
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });
});
