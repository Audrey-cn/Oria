import { createRef, useState } from 'react';
import { readFileSync } from 'node:fs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  BotListSidebar,
  ShellModeTabs,
  useBotShell,
  useBotShellMode,
} from '../../src/modules/bot-shell';
import {
  defaultObjectCompanion,
  getBotAppearance,
  saveBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotHostEvent,
  BotLanguage,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

function Workbench({
  language,
  options,
  showChief = false,
}: {
  language: BotLanguage;
  options?: Parameters<typeof useBotShellMode>[1];
  showChief?: boolean;
}) {
  const { botsSurface, isBotsMode, modeToggle } = useBotShellMode(language, options);
  const [draft, setDraft] = useState('');
  return (
    <>
      <main
        aria-label="Workbench"
        data-shell-surface={showChief ? 'workbench' : undefined}
        aria-hidden={isBotsMode}
        inert={isBotsMode}
      >
        <header>{modeToggle}</header>
        {showChief && <BotOrb slug={null} size="hero" language={language} />}
        <input
          aria-label="Workbench draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </main>
      {botsSurface}
    </>
  );
}

function createEventBridge() {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const onEvent = vi.fn((listener: (event: BotHostEvent) => void) => {
    listeners.add(listener);
    return vi.fn(() => {
      listeners.delete(listener);
    });
  });
  return {
    onEvent,
    emit: (event: BotHostEvent) => listeners.forEach((listener) => listener(event)),
  };
}

let listProfiles: ReturnType<typeof vi.fn>;
let events: ReturnType<typeof createEventBridge>;

function expectSubscriptionsReleased(count: number) {
  expect(events.onEvent).toHaveBeenCalledTimes(count);
  for (const subscription of events.onEvent.mock.results)
    expect(subscription.value).toHaveBeenCalledOnce();
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.removeItem('new-cc-bot-panels:v1');
  localStorage.removeItem('oria:bot-appearance:v1');
  listProfiles = vi.fn(async () => []);
  events = createEventBridge();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: {
        listProfiles,
        listSessions: vi.fn(async () => []),
        getProfileCatalog: vi.fn(async () => ({ activeProfile: null, profiles: [] })),
        onEvent: events.onEvent,
      },
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('oria:bot-appearance:v1');
  vi.restoreAllMocks();
});

function installChiefFlight() {
  installIdentityApi();
  const api = window.electronAPI.oriaCore;
  const getCatalog = api.getProfileCatalog;
  api.listProfiles = vi.fn(async () => ['default', 'alpha', 'beta']);
  api.getProfileCatalog = vi.fn(async () => {
    const catalog = await getCatalog!();
    return {
      ...catalog,
      profiles: [{ profile: 'default', name: 'Default' }, ...catalog.profiles],
    };
  });

  const animate = vi.fn((frames: Keyframe[], timing: KeyframeAnimationOptions) => ({
    frames,
    timing,
    onfinish: () => {},
    oncancel: () => {},
    cancel: vi.fn(),
  }));
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  onTestFinished(() => {
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });
  const animationFor = (element: HTMLElement) => {
    const result = animate.mock.results[animate.mock.contexts.lastIndexOf(element)];
    if (result?.type !== 'return') throw new Error(`No animation for ${element.className}`);
    return result.value;
  };
  const portal = () => document.querySelector<HTMLElement>('.bot-companion-portal');
  return { animate, animationFor, portal };
}

describe('Workbench and Bots mode switch', () => {
  it('retains the Bots DOM and subscriptions across mode switches without taking Workbench shortcuts', async () => {
    const shortcuts = vi.fn();
    render(<Workbench language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    const bots = await screen.findByRole('region', { name: 'Bots' });
    await waitFor(() => expect(listProfiles).toHaveBeenCalledOnce());
    const back = screen.getByRole('button', { name: 'Back to Workbench' });
    fireEvent.click(back);

    document.addEventListener('keydown', shortcuts);
    try {
      const workbench = screen.getByRole('main', { name: 'Workbench' });
      for (const key of ['k', 'b', 't']) {
        expect(fireEvent.keyDown(workbench, { key, metaKey: true, shiftKey: key === 't' })).toBe(
          true
        );
      }
      expect(shortcuts).toHaveBeenCalledTimes(3);
      expect(bots.isConnected).toBe(true);
      expect(bots.closest('[inert]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
      expect(screen.getByRole('region', { name: 'Bots' })).toBe(bots);
      expect(document.activeElement).toBe(back);
      expect(listProfiles).toHaveBeenCalledOnce();
      expect(events.onEvent.mock.results[0].value).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', shortcuts);
    }
  });

  it('flies from and to the compact Chief while another Bot has an open drawer', async () => {
    const { animate, animationFor, portal } = installChiefFlight();
    render(<Workbench language="en" showChief />);
    const workbenchChief = document.querySelector<HTMLElement>(
      '[data-shell-surface="workbench"] .bot-orb'
    )!;
    vi.spyOn(
      workbenchChief.querySelector('.object-companion')!,
      'getBoundingClientRect'
    ).mockReturnValue(new DOMRect(500, 200, 148, 148));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    expect(portal()?.style.visibility).toBe('hidden');

    const selectBeta = await screen.findByRole('button', { name: 'Select Bot Beta' });
    await waitFor(() => expect(portal()).toBeNull());
    expect(animate).not.toHaveBeenCalled();

    fireEvent.click(selectBeta);
    fireEvent.click(screen.getByRole('button', { name: 'Bot activity' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    openAppearanceDisclosure();

    const chief = document.querySelector<HTMLElement>('.bot-card[data-bot-chief="true"] .bot-orb')!;
    const beta = document.querySelector<HTMLElement>('.bot-drawer-hero .bot-orb')!;
    expect(chief).toBeTruthy();
    expect(beta).toBeTruthy();
    vi.spyOn(chief.querySelector('.object-companion')!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(20, 300, 52, 52)
    );
    vi.spyOn(beta.querySelector('.object-companion')!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(750, 200, 140, 140)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    expect(portal()?.style.left).toBe('20px');
    expect(portal()?.dataset.flightCompact).toBe('false');
    expect(portal()?.style.visibility).toBe('visible');
    expect(workbenchChief.style.opacity).toBe('');
    expect(animationFor(workbenchChief).frames).toEqual([
      { opacity: 0, offset: 0 },
      { opacity: 0, offset: 280 / 360 },
    ]);
    act(() => animationFor(portal()!).onfinish());
    expect(workbenchChief.style.opacity).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    expect(portal()?.style.visibility).toBe('visible');
    expect(portal()?.dataset.flightCompact).toBe('true');
    expect(chief.style.opacity).toBe('');
    expect(animationFor(chief).timing).toMatchObject({ duration: 360, fill: 'backwards' });
    expect(animate.mock.contexts).not.toContain(beta);
    expect(beta.style.opacity).toBe('');
    act(() => animationFor(portal()!).onfinish());
    expect(chief.style.opacity).toBe('');
    expect(portal()?.style.visibility).toBe('visible');
    await waitFor(() => expect(portal()).toBeNull());
  });

  it.each([
    ['unknown', 'ready', 'finish'],
    ['ready', 'stopped', 'cancel'],
    ['unknown', 'ready', 'switch back'],
  ] as const)(
    'preserves Chief gateway styling when %s becomes %s before flight %s',
    async (from, to, end) => {
      const { animationFor, portal } = installChiefFlight();
      type StatusListener = (status: { state: string }) => void;
      const listeners = new Set<StatusListener>();
      const emit = (state: string) =>
        act(() => listeners.forEach((listener) => listener({ state })));
      Object.assign(window.electronAPI.oriaCore, {
        onStatus: (listener: StatusListener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });
      render(<Workbench language="en" showChief />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
      await screen.findByRole('button', { name: 'Select Bot Beta' });
      const chief = document.querySelector<HTMLElement>(
        '.bot-card[data-bot-chief="true"] .bot-orb'
      )!;
      const workbench = document.querySelector<HTMLElement>(
        '[data-shell-surface="workbench"] .bot-orb'
      )!;
      vi.spyOn(chief.querySelector('.object-companion')!, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(20, 300, 52, 52)
      );
      vi.spyOn(
        workbench.querySelector('.object-companion')!,
        'getBoundingClientRect'
      ).mockReturnValue(new DOMRect(500, 200, 148, 148));

      if (from === 'ready') emit(from);
      expect(chief.dataset.gatewayState).toBe(from);
      fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
      const flight = animationFor(portal()!);
      const target = animationFor(chief);
      expect(chief.style.opacity).toBe(from === 'ready' ? '' : '0.55');
      emit(to);
      expect(chief.dataset.gatewayState).toBe(to);
      const expectedOpacity = to === 'ready' ? '' : '0.55';
      expect(chief.style.opacity).toBe(expectedOpacity);
      if (end === 'switch back') {
        fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
      } else {
        act(() => (end === 'finish' ? flight.onfinish() : flight.oncancel()));
        await waitFor(() => expect(portal()).toBeNull());
      }
      expect(chief.style.filter).toBe(to === 'ready' ? '' : 'grayscale(1)');
      expect(chief.style.opacity).toBe(expectedOpacity);
      expect(target.cancel).toHaveBeenCalledOnce();
    }
  );

  it('resumes the active backdrop without cross-fading from the previous Bot palette', async () => {
    installIdentityApi();
    saveBotAppearance('alpha', { paletteName: 'cyan-blue' });
    saveBotAppearance('beta', { paletteName: 'rose-berry' });
    render(<Workbench language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select Bot Beta' }));
    const backdrop = document.querySelector('[data-bot-nebula]');
    const activeLayer = Array.from(
      backdrop!.querySelectorAll<HTMLElement>('.bot-nebula-layer')
    ).find((node) => node.style.opacity === '1')!;
    expect(activeLayer.style.getPropertyValue('--nebula-previous-opacity')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    expect(document.querySelector('[data-bot-nebula]')).toBe(backdrop);
    expect(activeLayer.style.getPropertyValue('--nebula-previous-opacity')).toBe('1');
  });

  it.each(['settings', 'tasks'] as const)(
    'restores both Bot panels after a mode switch and full remount with %s open',
    async (kind) => {
      installIdentityApi();
      const view = render(<Workbench language="en" />);
      const openBots = async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
        await screen.findByRole('button', { name: 'Select Bot Alpha', current: true });
      };
      await openBots();
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
      const label = kind === 'settings' ? 'Bot settings' : 'Activity';
      if (kind === 'settings') {
        fireEvent.click(screen.getByRole('button', { name: 'Bot activity' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Bot panel' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
      }
      expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
        'true'
      );
      fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
      await openBots();
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
      expect(screen.getByRole('complementary', { name: label })).toBeTruthy();
      view.unmount();
      const reloaded = render(<Workbench language="en" />);
      await openBots();
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
      expect(screen.getByRole('complementary', { name: label })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Bot panel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
      reloaded.unmount();
      render(<Workbench language="en" />);
      await openBots();
      expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeTruthy();
      expect(screen.queryByRole('complementary', { name: label })).toBeNull();
      expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
        'false'
      );
    }
  );

  it.each(['workbench', 'bots'] as const)(
    'renders a compact 36px mode track with 44px targets in %s',
    (mode) => {
      const styles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
      render(
        <>
          <style>{styles}</style>
          <div className="shell-dock-user-row">
            <ShellModeTabs mode={mode} language="en" onSelect={vi.fn()} />
          </div>
        </>
      );
      const pill = screen.getByRole('group', { name: 'Shell mode' });
      const capsule = pill.parentElement!;
      expect(getComputedStyle(capsule).height).toBe('44px');
      expect(getComputedStyle(pill).height).toBe('36px');
      expect(getComputedStyle(pill).maxWidth).toBe('180px');
      const buttons = within(pill).getAllByRole('button');
      for (const button of buttons) {
        expect(getComputedStyle(button).height).toBe('44px');
        expect(button.getAttribute('aria-pressed')).toBe(
          String(button.getAttribute('data-shell-mode-toggle') === mode)
        );
      }
      const icons = pill.querySelectorAll('button svg');
      expect(icons).toHaveLength(2);
      for (const icon of icons) {
        expect(icon.getAttribute('width')).toBe('14');
        expect(icon.getAttribute('stroke-width')).toBe('1.65');
      }
    }
  );

  it('reveals the incoming shell over a solid outgoing surface in both directions', () => {
    const styles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
    const view = render(
      <>
        <style>{styles}</style>
        <div data-companion-shell>
          <div className="shell-mode-surface" data-shell-surface="workbench" aria-hidden="false" />
          <div className="shell-mode-surface" data-shell-surface="bots" aria-hidden="true" />
        </div>
      </>
    );
    const [workbench, bots] = view.container.querySelectorAll('.shell-mode-surface');
    const expectReveal = (incoming: Element, outgoing: Element) => {
      expect(getComputedStyle(outgoing).opacity).toBe('1');
      expect(getComputedStyle(outgoing).zIndex).toBe('1');
      // Outgoing view stays painted for the whole fade, then flips to hidden.
      expect(getComputedStyle(outgoing).transition).toBe('visibility 0s linear 0.15s');
      expect(getComputedStyle(incoming).zIndex).toBe('2');
      expect(getComputedStyle(incoming).animationName).toBe('shell-mode-surface-in');
      expect(getComputedStyle(incoming).animationDuration).toBe('0.15s');
    };
    expectReveal(workbench, bots);
    workbench.setAttribute('aria-hidden', 'true');
    bots.setAttribute('aria-hidden', 'false');
    expectReveal(bots, workbench);
    bots.parentElement!.classList.add('reduce-motion');
    expect(getComputedStyle(bots).animation).toBe('none');
    expect(getComputedStyle(workbench).transition).toBe('none');
    expect(getComputedStyle(workbench).visibility).toBe('hidden');
  });

  it.each(['en', 'zh'] as const)(
    'shares a controlled, accessible %s segmented control and forwards Bots focus',
    (language) => {
      const onSelect = vi.fn();
      const botsRef = createRef<HTMLButtonElement>();
      const view = render(
        <ShellModeTabs mode="workbench" language={language} onSelect={onSelect} ref={botsRef} />
      );
      const tabs = screen.getByRole('group');
      const [workbench, bots] = within(tabs).getAllByRole('button');
      expect(workbench.textContent).toBe(language === 'zh' ? '工作台' : 'Workbench');
      expect(bots.textContent).toBe(language === 'zh' ? '伙伴' : 'Bots');
      expect(workbench.title).toBe(language === 'zh' ? '工作台' : 'Workbench');
      expect(bots.title).toBe(
        language === 'zh'
          ? '智能体：可选的伙伴与会话'
          : 'Bots: optional companions and conversations'
      );
      expect(workbench.querySelector('svg.lucide-square-terminal')).toBeTruthy();
      expect(bots.querySelector('svg.lucide-orbit')).toBeTruthy();
      expect(workbench.getAttribute('aria-pressed')).toBe('true');
      expect(bots.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(bots);
      expect(onSelect).toHaveBeenLastCalledWith('bots');
      view.rerender(
        <ShellModeTabs mode="bots" language={language} onSelect={onSelect} ref={botsRef} />
      );
      expect(workbench.getAttribute('aria-pressed')).toBe('false');
      expect(bots.getAttribute('aria-pressed')).toBe('true');
      botsRef.current?.focus();
      expect(document.activeElement).toBe(bots);
      fireEvent.click(workbench);
      expect(onSelect).toHaveBeenLastCalledWith('workbench');
    }
  );
  it.each([
    { language: 'en' as const, botsLabel: 'Switch to Bots', workbenchLabel: 'Back to Workbench' },
    { language: 'zh' as const, botsLabel: '切换到伙伴', workbenchLabel: '切换到工作台' },
  ])(
    'defaults to Workbench and completes the $language round trip',
    async ({ language, botsLabel, workbenchLabel }) => {
      const view = render(<Workbench language={language} />);
      expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
      await waitFor(() => expect(listProfiles).toHaveBeenCalledOnce());
      expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
      fireEvent.change(screen.getByRole('textbox', { name: 'Workbench draft' }), {
        target: { value: 'Keep this draft' },
      });

      const botsToggle = screen.getByRole('button', { name: botsLabel });
      expect(botsToggle.getAttribute('data-shell-mode-toggle')).toBe('bots');
      expect(botsToggle.getAttribute('aria-pressed')).toBe('false');
      expect(
        screen.getByRole('button', { name: workbenchLabel }).getAttribute('aria-pressed')
      ).toBe('true');
      fireEvent.click(botsToggle);
      expect((await screen.findByRole('region', { name: 'Bots' })).getAttribute('lang')).toBe(
        language
      );
      expect(screen.queryByRole('main', { name: 'Workbench' })).toBeNull();
      await waitFor(() => expect(listProfiles).toHaveBeenCalledOnce());

      const workbenchToggle = screen.getByRole('button', { name: workbenchLabel });
      expect(workbenchToggle.getAttribute('data-shell-mode-toggle')).toBe('workbench');
      expect(workbenchToggle.getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByRole('button', { name: botsLabel }).getAttribute('aria-pressed')).toBe(
        'true'
      );
      expect(workbenchToggle.closest('[data-shell-sidebar-topbar]')).toBeNull();
      expect(workbenchToggle.closest('.shell-bottom-dock .shell-dock-user-row')).toBeTruthy();
      expect(
        document.querySelector('[data-shell-sidebar-topbar] [data-bot-sidebar-toggle]')
      ).toBeTruthy();
      expect(document.querySelectorAll('[data-shell-mode-toggle]')).toHaveLength(4);
      expect(document.activeElement).toBe(workbenchToggle);
      fireEvent.click(workbenchToggle);

      expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
      expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
      expect(
        (screen.getByRole('textbox', { name: 'Workbench draft' }) as HTMLInputElement).value
      ).toBe('Keep this draft');
      expect(document.activeElement).toBe(screen.getByRole('button', { name: botsLabel }));
      view.unmount();
      expectSubscriptionsReleased(2);
    }
  );

  it.each([
    { language: 'en' as const, settingsLabel: 'Settings · ⌘,' },
    { language: 'zh' as const, settingsLabel: '设置 · ⌘,' },
  ])(
    'opens $language settings from the quiet identity row and preserves the collapsed switch',
    async ({ language, settingsLabel }) => {
      const openSettings = vi.fn();
      const avatar = 'data:image/png;base64,aGVsbG8=';
      render(
        <Workbench
          language={language}
          options={{
            onOpenSettings: openSettings,
            userAvatar: JSON.stringify({ source: 'upload', uploadData: avatar }),
            userName: 'Avery',
          }}
        />
      );
      fireEvent.click(
        screen.getByRole('button', { name: language === 'zh' ? '切换到伙伴' : 'Switch to Bots' })
      );
      await waitFor(() => expect(listProfiles).toHaveBeenCalledOnce());
      const settings = screen.getByRole('button', { name: `Avery · ${settingsLabel}` });
      expect(screen.queryByRole('button', { name: settingsLabel, exact: true })).toBeNull();
      const dock = settings.closest('.shell-bottom-dock');
      expect(dock).toBeTruthy();
      // Avatar-only account control: the name label is visually hidden, aria-label carries it.
      expect(settings.getAttribute('title')).toBeNull();
      expect(within(settings).getByText('Avery').getAttribute('title')).toBeNull();
      expect(within(settings).getByRole('img').getAttribute('src')).toBe(avatar);
      const userName = screen.getByText('Avery');
      expect(userName.getAttribute('aria-hidden')).toBe('false');
      const modes = within(dock as HTMLElement).getByRole('group', {
        name: language === 'zh' ? '界面模式' : 'Shell mode',
      });
      expect(settings.nextElementSibling).toBe(modes);
      expect(within(modes).getAllByRole('button')).toHaveLength(2);
      const gatewayLabel =
        language === 'zh'
          ? 'Oria Core 网关状态不可用 · 点击管理'
          : 'Oria Core gateway status unavailable · Click to manage';
      const gateway = screen.getByRole('button', { name: gatewayLabel });
      expect(gateway.closest('.bot-header-actions')).toBeTruthy();
      fireEvent.click(settings);
      expect(openSettings).toHaveBeenCalledOnce();
      fireEvent.click(
        screen.getByRole('button', { name: language === 'zh' ? '收起侧栏' : 'Collapse sidebar' })
      );
      expect(within(dock as HTMLElement).queryByRole('group')).toBeNull();
      expect(screen.getByRole('button', { name: gatewayLabel })).toBe(gateway);
      const collapsedAvatar = screen.getByRole('button', { name: settingsLabel });
      const dockTools = within(dock as HTMLElement);
      const back = dockTools.getByRole('button', {
        name: language === 'zh' ? '切换到工作台' : 'Back to Workbench',
      });
      expect(dockTools.getAllByRole('button')).toEqual([
        dockTools.getByRole('button', { name: language === 'zh' ? '收件箱' : 'Inbox' }),
        dockTools.getByRole('button', {
          name: language === 'zh' ? '新建 Bot / 群聊' : 'New Bot / Group',
        }),
        back,
        collapsedAvatar,
      ]);
      expect(dock?.classList.contains('shell-bottom-dock--collapsed')).toBe(true);
      expect(screen.getByText('Avery')).toBe(userName);
      expect(userName.getAttribute('aria-hidden')).toBe('true');
      expect(screen.queryByRole('button', { name: `Avery · ${settingsLabel}` })).toBeNull();
      fireEvent.click(collapsedAvatar);
      expect(openSettings).toHaveBeenCalledTimes(2);
      fireEvent.click(back);
      expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
    }
  );

  it('shows User for a missing Bots display name', async () => {
    render(<Workbench language="en" options={{ userName: '  ' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await waitFor(() => expect(listProfiles).toHaveBeenCalledOnce());
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'User · Settings · ⌘,' })).toBeTruthy();
  });

  it('lights only the selected card orb when direct and group cards share a profile', () => {
    const cards: BotCardView[] = [
      {
        id: 'direct:alpha',
        profile: 'alpha',
        displayName: 'Alpha',
        subtitle: '',
        updatedAt: null,
        running: false,
        linkedSessionCount: 1,
        linkedRoutineCount: 0,
        kind: 'direct',
      },
      {
        id: 'group:team',
        profile: 'alpha',
        displayName: 'Team',
        subtitle: '',
        updatedAt: null,
        running: true,
        linkedSessionCount: 1,
        linkedRoutineCount: 0,
        kind: 'group',
        sessionId: 'team',
      },
    ];
    const props = {
      language: 'en' as const,
      cards,
      selectedProfile: 'alpha',
      search: '',
      onSearch: vi.fn(),
      onSelect: vi.fn(),
      onCreate: vi.fn(async () => false),
      canCreate: false,
      creating: false,
      loading: false,
      onSwitchToWorkbench: vi.fn(),
    };
    const view = render(<BotListSidebar {...props} selectedCardId="group:team" />);
    const orb = (name: string) =>
      screen.getByRole('button', { name: `Select Bot ${name}` }).querySelector('[data-bot-orb]');
    expect(orb('Alpha')?.getAttribute('data-active')).toBe('false');
    expect(orb('Team')?.getAttribute('data-active')).toBe('true');
    view.rerender(<BotListSidebar {...props} selectedCardId="direct:alpha" />);
    expect(orb('Alpha')?.getAttribute('data-active')).toBe('true');
    expect(orb('Team')?.getAttribute('data-active')).toBe('false');
    view.rerender(<BotListSidebar {...props} selectedCardId="" />);
    expect(orb('Alpha')?.getAttribute('data-active')).toBe('false');
    expect(orb('Team')?.getAttribute('data-active')).toBe('false');
    view.rerender(<BotListSidebar {...props} selectedProfile={null} />);
    expect(orb('Alpha')?.getAttribute('data-active')).toBe('false');
    expect(orb('Team')?.getAttribute('data-active')).toBe('false');
  });

  it('keeps orb selection and listening independent from its running status', () => {
    const view = render(<BotOrb slug="alpha" language="en" />);
    const orb = view.container.querySelector('[data-bot-orb]');
    expect(orb?.getAttribute('data-active')).toBe('false');
    expect(orb?.getAttribute('data-listening')).toBe('false');
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<BotOrb slug="alpha" language="en" active listening running />);
    expect(orb?.getAttribute('data-active')).toBe('true');
    expect(orb?.getAttribute('data-listening')).toBe('true');
    expect(orb?.getAttribute('data-running')).toBe('true');
    expect(orb?.getAttribute('data-motion-state')).toBe('thinking');
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Thinking');
  });

  it('can return to Workbench when the Bots runtime is unavailable', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} });
    render(<Workbench language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
  });

  it('returns to the preserved Workbench and hands off the exact inspected session', async () => {
    const inspected: string[] = [];
    Object.assign(window.electronAPI.oriaCore, {
      listProfiles: vi.fn(async () => ['alpha']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: null,
        profiles: [{ profile: 'alpha', name: 'Alpha' }],
      })),
      listSessions: vi.fn(async () => [
        {
          sessionId: 'inspect-session',
          storedSessionId: 'inspect-session',
          profile: 'alpha',
          workspaceKind: 'projectless',
          parentSessionId: null,
          archived: false,
          source: 'desktop',
        },
      ]),
      activateSession: vi.fn(async () => {}),
      getHistory: vi.fn(async () => []),
    });
    const view = render(
      <Workbench language="en" options={{ onInspectInWorkbench: (id) => inspected.push(id) }} />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Workbench draft' }), {
      target: { value: 'Preserved draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect in Workbench' }));
    expect(inspected).toEqual(['inspect-session']);
    expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: 'Workbench draft' }) as HTMLInputElement).value
    ).toBe('Preserved draft');
    view.unmount();
    expectSubscriptionsReleased(3);
  });
  it('recovers a group history error, completes a turn and resumes persisted digests after a shell round trip', async () => {
    const session = (id: string, title: string, isGroup = false): BotSession => ({
      sessionId: id,
      storedSessionId: id,
      profile: 'alpha',
      title,
      updatedAt: isGroup ? '2026-01-01' : '2026-02-01',
      parentSessionId: null,
      pinned: false,
      source: 'desktop',
      archived: false,
      semanticArchive: null,
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      isGroup,
    });
    const sessions = [session('direct', 'Alpha'), session('group', 'Research circle', true)];
    let groupHistoryFailed = false;
    let complete = false;
    const getHistory: BotOriaCoreApi['getHistory'] = vi.fn(async (id) => {
      if (id === 'group' && !groupHistoryFailed) {
        groupHistoryFailed = true;
        throw new Error('Group history temporarily offline');
      }
      return id === 'group'
        ? [
            {
              role: 'system',
              source: 'cron',
              content: 'Daily group digest',
              timestamp: '2026-11-27T09:00:00Z',
            },
            ...(complete ? [{ role: 'assistant' as const, content: 'Shared final answer' }] : []),
          ]
        : [{ role: 'assistant', content: 'Direct history' }];
    });
    const submitPrompt = vi.fn(async () => ({ accepted: true as const }));
    Object.assign(window.electronAPI.oriaCore, {
      listProfiles: vi.fn(async () => ['alpha']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: null,
        profiles: [{ profile: 'alpha', name: 'Alpha' }],
      })),
      listSessions: vi.fn(async () => sessions),
      activateSession: vi.fn(async () => {}),
      getHistory,
      submitPrompt,
    });
    const view = render(<Workbench language="en" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Workbench draft' }), {
      target: { value: 'Preserved work' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await waitFor(() =>
      expect(within(screen.getByRole('log')).getByText('Direct history')).toBeTruthy()
    );
    expect(screen.queryByRole('button', { name: 'Groups', exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Research circle' }));
    await screen.findByText('Group history temporarily offline');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const log = within(screen.getByRole('log'));
    const digest = await log.findByRole('article', { name: 'Routine check' });
    expect(within(digest).getByText('Daily group digest')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Continue together' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(submitPrompt).toHaveBeenCalledWith({
        sessionId: 'group',
        text: 'Continue together',
        submissionId: expect.any(String),
      })
    );
    complete = true;
    sessions[1].updatedAt = '2026-11-27T10:00:00Z';
    act(() =>
      events.emit({
        type: 'message.complete',
        session_id: 'group',
        payload: { text: 'Shared final answer' },
        receivedAt: Date.now(),
        ownerId: 1,
      })
    );
    expect(log.getByText('Shared final answer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    expect(
      (screen.getByRole('textbox', { name: 'Workbench draft' }) as HTMLInputElement).value
    ).toBe('Preserved work');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await screen.findByRole('heading', { name: 'Research circle' });
    const resumed = within(screen.getByRole('log'));
    expect(await resumed.findByText('Shared final answer')).toBeTruthy();
    const resumedDigests = resumed.getAllByRole('article', { name: 'Routine check' });
    expect(resumedDigests).toHaveLength(1);
    expect(within(resumedDigests[0]).getByText('Daily group digest')).toBeTruthy();
    expect(submitPrompt).toHaveBeenCalledTimes(1);
    view.unmount();
    // Release each runtime and retained-pane subscription.
    expectSubscriptionsReleased(3);
  });
});

const modelCatalog = (profile: string | null): PublicOriaCoreModelCatalog => ({
  profile,
  current: { provider: 'local', model: 'small' },
  sessionCurrent: null,
  deferred: null,
  refreshedAt: '2026-11-27T00:00:00Z',
  providers: [
    {
      slug: 'local',
      name: 'Local',
      source: 'local',
      configured: true,
      authenticated: true,
      available: true,
      current: true,
      userDefined: false,
      authKind: 'none',
      warning: null,
      models: ['small', 'large'].map((model) => ({
        provider: 'local',
        model,
        name: model === 'small' ? 'Small' : 'Large',
        featured: false,
        supportsFast: false,
        supportsReasoning: false,
        contextWindow: null,
        inputPrice: null,
        outputPrice: null,
        warning: null,
      })),
    },
  ],
});
function installIdentityApi(withSession = false, sessionId = 'alpha-session') {
  const listModelOptions = vi.fn(async ({ profile }: { profile: string | null }) =>
    modelCatalog(profile)
  );
  const setModel = vi.fn(
    async (input: PublicOriaCoreSetModelInput): Promise<PublicOriaCoreSetModelResult> => ({
      ...input,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    })
  );
  Object.assign(window.electronAPI.oriaCore, {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [
        { profile: 'alpha', name: 'Alpha' },
        { profile: 'beta', name: 'Beta' },
      ],
    })),
    listSessions: vi.fn(async () =>
      withSession
        ? [
            {
              sessionId,
              profile: 'alpha',
              workspaceKind: 'projectless',
              parentSessionId: null,
              archived: false,
              source: 'desktop',
            },
          ]
        : []
    ),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => []),
    listModelOptions,
    setModel,
  });
  return { listModelOptions, setModel };
}

describe('Bot soft steer', () => {
  let run = 0;
  async function runningBot(steer?: ElectronAPI['oriaCore']['steer']) {
    const sessionId = `steer-session-${++run}`;
    installIdentityApi(true, sessionId);
    const submitPrompt = vi.fn(async () => ({ accepted: true as const }));
    const interrupt = vi.fn(async () => ({
      accepted: true as const,
      status: 'interrupted' as const,
    }));
    Object.assign(window.electronAPI.oriaCore, { submitPrompt, steer, interrupt });
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    await act(async () => {
      expect(await result.current.sendPrompt('Start the draft.')).toBe(true);
    });
    const emit = (type: string, payload: Record<string, unknown>) =>
      act(() => {
        events.emit({ type, session_id: sessionId, payload, receivedAt: Date.now() });
      });
    return { result, sessionId, submitPrompt, interrupt, emit };
  }

  it('hands a burst to native steer while tool work is underway', async () => {
    const steer = vi.fn(async () => ({ accepted: true as const, status: 'queued' as const }));
    const { result, sessionId, submitPrompt, interrupt, emit } = await runningBot(steer);
    emit('tool.start', { tool_id: 'tool-1', tool_name: 'terminal' });
    await act(async () => {
      expect(await result.current.sendPrompt('Keep the citations.')).toBe(true);
      expect(await result.current.sendPrompt('Shorten the conclusion.')).toBe(true);
      expect(await result.current.sendPrompt('Use the original outline.')).toBe(true);
    });
    expect(result.current.pendingSteerCount).toBe(3);
    await waitFor(() => expect(steer).toHaveBeenCalledOnce());
    expect(steer).toHaveBeenCalledWith({
      sessionId,
      text: expect.stringMatching(
        /Keep the citations\.[\s\S]*Shorten the conclusion\.[\s\S]*Use the original outline\./
      ),
    });
    expect(result.current.thread.activeToolIds).toContain('tool-1');
    expect(submitPrompt).toHaveBeenCalledOnce();
    expect(interrupt).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.pendingSteerCount).toBe(0));
  });

  it('continues once on the original session after the tool and turn finish', async () => {
    const steer = vi.fn(async () => ({
      accepted: false as const,
      status: 'rejected' as const,
      reason: 'unavailable',
    }));
    const { result, sessionId, submitPrompt, emit, interrupt } = await runningBot(steer);
    emit('tool.start', { tool_id: 'tool-1', tool_name: 'terminal' });
    await act(async () => {
      await result.current.sendPrompt('Keep the citations.');
      await result.current.sendPrompt('Add an appendix.');
    });
    await waitFor(() => expect(steer).toHaveBeenCalledOnce());
    act(() => result.current.selectProfile('beta'));
    emit('tool.complete', { tool_id: 'tool-1' });
    expect(submitPrompt).toHaveBeenCalledOnce();
    emit('message.complete', { text: 'Draft complete.' });
    await waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(2));
    expect(submitPrompt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId,
        text: expect.stringMatching(/Keep the citations\.[\s\S]*Add an appendix\./),
      })
    );
    expect(result.current.selectedProfile).toBe('beta');
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('hard-stops immediately and clears follow-ups before they can be handed off', async () => {
    const { result, sessionId, submitPrompt, emit, interrupt } = await runningBot();
    await act(async () => {
      await result.current.sendPrompt('Discard this pending follow-up.');
      expect(await result.current.stopTurn()).toBe(true);
    });
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(result.current.pendingSteerCount).toBe(0);
    await act(async () =>
      emit('message.complete', { status: 'interrupted', text: 'Partial draft.' })
    );
    expect(submitPrompt).toHaveBeenCalledOnce();
  });

  it('preserves attachments in the continuation on hosts with text-only steer', async () => {
    const steer = vi.fn(async () => ({ accepted: true as const, status: 'queued' as const }));
    const { result, sessionId, submitPrompt, emit } = await runningBot(steer);
    await act(async () => {
      await result.current.sendPrompt('Use the attached notes.', [
        { id: 'notes', kind: 'file', name: 'notes.md', path: '/tmp/notes.md' },
      ]);
      await result.current.sendPrompt('Keep the citations.');
    });
    emit('message.complete', { text: 'Draft complete.' });
    await waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(2));
    expect(submitPrompt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId,
        text: expect.stringMatching(
          /Use the attached notes\.[\s\S]*Keep the citations\.[\s\S]*notes\.md/
        ),
      })
    );
    expect(steer).not.toHaveBeenCalled();
  });

  it('does not replay a late native rejection after Stop', async () => {
    let rejectSteer!: (receipt: Awaited<ReturnType<ElectronAPI['oriaCore']['steer']>>) => void;
    const steer = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<ElectronAPI['oriaCore']['steer']>>>((resolve) => {
          rejectSteer = resolve;
        })
    );
    const { result, submitPrompt, emit } = await runningBot(steer);
    await act(async () => {
      await result.current.sendPrompt('Discard this pending handoff.');
    });
    await waitFor(() => expect(steer).toHaveBeenCalledOnce());
    await act(async () => {
      await result.current.stopTurn();
      rejectSteer({ accepted: false, status: 'rejected', reason: 'interrupted' });
    });
    await act(async () =>
      emit('message.complete', { status: 'interrupted', text: 'Partial draft.' })
    );
    expect(submitPrompt).toHaveBeenCalledOnce();
    expect(result.current.pendingSteerCount).toBe(0);
  });
});

async function openIdentitySettings(language: BotLanguage = 'en') {
  render(<Workbench language={language} />);
  fireEvent.click(
    screen.getByRole('button', { name: language === 'zh' ? '切换到伙伴' : 'Switch to Bots' })
  );
  await screen.findByRole('heading', { name: 'Alpha' });
  fireEvent.click(
    screen.getByRole('button', { name: language === 'zh' ? 'Bot 动态' : 'Bot activity' })
  );
  await act(async () =>
    fireEvent.click(screen.getByRole('tab', { name: language === 'zh' ? '设置' : 'Settings' }))
  );
  return within(
    screen.getByRole('region', { name: language === 'zh' ? '智能体设置' : 'Bot settings' })
  );
}

function IdentityDrawerHarness() {
  const controller = useBotShell();
  return (
    <>
      <button onClick={() => controller.setDrawerTab('settings')}>Open identity</button>
      <button onClick={() => controller.selectProfile('beta')}>Choose Beta</button>
      <BotInfoDrawer
        language="en"
        controller={controller}
        onClose={() => controller.setDrawerTab(null)}
      />
      <output aria-label="Current identity">{controller.selectedBot?.displayName}</output>
    </>
  );
}
function openAppearanceDisclosure() {
  const trigger = screen.getByRole('button', { name: /^(Appearance|形象)$/ });
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
}

async function openIsolatedIdentity() {
  render(<IdentityDrawerHarness />);
  await waitFor(() => expect(screen.getByLabelText('Current identity').textContent).toBe('Alpha'));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open identity' })));
  openAppearanceDisclosure();
  return within(screen.getByRole('region', { name: 'Bot settings' }));
}

describe('Bot identity Settings', () => {
  it('previews motion on the drawer hero and resets on tab and bot changes', async () => {
    installIdentityApi();
    const panel = await openIsolatedIdentity();
    const hero = () => document.querySelector('.bot-drawer-hero .bot-orb');
    fireEvent.click(panel.getByRole('button', { name: 'Think' }));
    expect(hero()?.getAttribute('data-motion-state')).toBe('thinking');
    expect(document.querySelectorAll('.bot-identity-preview .bot-orb')).toHaveLength(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(hero()?.getAttribute('data-motion-state')).not.toBe('thinking');
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    openAppearanceDisclosure();
    fireEvent.click(screen.getByRole('button', { name: 'Think' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Beta' }));
    await waitFor(() => expect(screen.getByLabelText('Current identity').textContent).toBe('Beta'));
    expect(hero()?.getAttribute('data-motion-state')).not.toBe('thinking');
  });

  it.each(['en', 'zh'] as const)(
    'edits %s identity and updates cards and the drawer portrait immediately',
    async (language) => {
      const { listModelOptions } = installIdentityApi();
      const panel = await openIdentitySettings(language);
      openAppearanceDisclosure();
      expect(screen.getAllByRole('tab')).toHaveLength(2);
      const identities = within(
        panel.getByRole('radiogroup', { name: language === 'zh' ? '形象' : 'Appearance' })
      );
      expect(identities.getAllByRole('radio')).toHaveLength(9);
      const bell = identities.getByRole('radio', { name: language === 'zh' ? '小铃' : 'Bell' });
      fireEvent.click(bell);
      expect(bell.getAttribute('aria-checked')).toBe('true');
      expect(getBotAppearance('alpha').persona).toBe('desk-bell');
      expect(
        document.querySelector('.bot-drawer-hero [data-object-companion="desk-bell"]')
      ).toBeTruthy();
      const name = panel.getByRole('textbox', {
        name: language === 'zh' ? '名称' : 'Name',
      });
      fireEvent.change(name, { target: { value: 'My Alpha' } });
      fireEvent.keyDown(name, { key: 'Enter' });
      // The sidebar remains a navigation target while the inspector previews its portrait.
      expect(
        screen.getByRole('button', { name: /Select Bot My Alpha|选择 Bot My Alpha/ })
      ).toBeTruthy();
      const header = within(screen.getByRole('main').querySelector('.bot-header')!);
      const drawer = within(
        screen.getByRole('complementary', {
          name: language === 'zh' ? '智能体设置' : 'Bot settings',
        })
      );
      expect(header.getByRole('heading', { name: 'My Alpha' })).toBeTruthy();
      expect(drawer.getByRole('heading', { name: 'My Alpha' })).toBeTruthy();
      await waitFor(() => expect(listModelOptions).toHaveBeenCalledWith({ profile: 'alpha' }));
      act(() => saveBotAppearance('alpha', { displayName: 'External rename' }));
      expect(header.getByRole('heading', { name: 'External rename' })).toBeTruthy();
      expect(drawer.getByRole('heading', { name: 'External rename' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Select Bot Beta|选择 Bot Beta/ }));
      expect(
        (
          screen.getByRole('textbox', {
            name: language === 'zh' ? '名称' : 'Name',
          }) as HTMLInputElement
        ).value
      ).toBe('');
      expect(getBotAppearance('beta').displayName).toBeUndefined();
      await waitFor(() => expect(listModelOptions).toHaveBeenCalledWith({ profile: 'beta' }));
      await waitFor(() =>
        expect(
          (
            screen.getByRole('button', {
              name: language === 'zh' ? '模型' : 'Model',
            }) as HTMLSelectElement
          ).disabled
        ).toBe(false)
      );
    }
  );

  it('offers vector identities without randomize or photo upload controls', async () => {
    installIdentityApi();
    const panel = await openIdentitySettings();
    openAppearanceDisclosure();
    expect(panel.getByRole('radio', { name: 'Cup' })).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Random' })).toBeNull();
    expect(panel.queryByLabelText('Upload photo')).toBeNull();
  });

  it('shows model saving, failure, deferred selection and Hermes confirmation feedback', async () => {
    const { setModel } = installIdentityApi();
    const panel = await openIdentitySettings();
    const select = panel.getByRole('button', { name: 'Model' }) as HTMLButtonElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.click(select);
    const large = panel.getByRole('radio', { name: 'Large' });
    let reject!: (error: Error) => void;
    setModel.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        })
    );
    fireEvent.click(large);
    const modelStatus = panel.getByRole('status', { name: '' });
    expect(modelStatus.textContent).toBe('Saving model…');
    await act(async () => reject(new Error('Provider offline')));
    expect(panel.getByRole('alert').textContent).toContain('Provider offline');
    expect(select.textContent).toBe('Small');
    setModel.mockResolvedValueOnce({
      provider: 'local',
      model: 'large',
      scope: 'profile',
      deferred: false,
      confirmationRequired: true,
      confirmationMessage: 'Confirm model cost',
    });
    fireEvent.click(large);
    await panel.findByText('Confirm model cost');
    expect(select.textContent).toBe('Small');
    setModel.mockResolvedValueOnce({
      provider: 'local',
      model: 'large',
      scope: 'profile',
      deferred: true,
      confirmationRequired: false,
      confirmationMessage: null,
    });
    fireEvent.click(panel.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(modelStatus.textContent).toBe('Selected model will apply on the next turn.')
    );
    expect(select.textContent).toBe('Large');
    expect(setModel).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmExpensiveModel: true })
    );
  });

  it('does not apply a late catalog or model completion to another Bot', async () => {
    const { listModelOptions, setModel } = installIdentityApi();
    let resolveCatalog!: (value: PublicOriaCoreModelCatalog) => void;
    listModelOptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCatalog = resolve;
        })
    );
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.selectedProfile).toBe('alpha'));
    act(() => result.current.setDrawerTab('settings'));
    act(() => result.current.selectProfile('beta'));
    await waitFor(() => expect(result.current.modelState.catalog?.profile).toBe('beta'));
    await act(async () => resolveCatalog(modelCatalog('alpha')));
    expect(result.current.modelState.catalog?.profile).toBe('beta');
    let resolveModel!: (value: PublicOriaCoreSetModelResult) => void;
    setModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveModel = resolve;
        })
    );
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.setBotModel('local', 'large');
    });
    act(() => result.current.selectProfile('alpha'));
    await waitFor(() => expect(result.current.modelState.catalog?.profile).toBe('alpha'));
    await act(async () => {
      resolveModel({
        provider: 'local',
        model: 'large',
        scope: 'profile',
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      });
      await pending;
    });
    expect(result.current.modelState.selection?.model).toBe('small');
    expect(getBotAppearance('alpha').displayName).toBeUndefined();
  });
  it('saves names on blur, trims whitespace and resets an empty custom name', async () => {
    installIdentityApi();
    const panel = await openIsolatedIdentity();
    await waitFor(() =>
      expect((panel.getByRole('button', { name: 'Model' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.change(panel.getByRole('textbox', { name: 'Name' }), {
      target: { value: '  Helper  ' },
    });
    fireEvent.blur(panel.getByRole('textbox', { name: 'Name' }));
    expect(getBotAppearance('alpha').displayName).toBe('Helper');
    fireEvent.change(panel.getByRole('textbox', { name: 'Name' }), {
      target: { value: '   ' },
    });
    fireEvent.blur(panel.getByRole('textbox', { name: 'Name' }));
    expect(getBotAppearance('alpha').displayName).toBeUndefined();
    expect((panel.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('');
    fireEvent.change(panel.getByRole('textbox', { name: 'Name' }), {
      target: { value: '' },
    });
    fireEvent.blur(panel.getByRole('textbox', { name: 'Name' }));
    expect((panel.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('');
  });

  it('clears a saved photo when choosing a vector identity', async () => {
    installIdentityApi();
    saveBotAppearance('alpha', { photoDataUrl: 'data:image/png;base64,cGhvdG8=' });
    const panel = await openIsolatedIdentity();
    fireEvent.click(panel.getByRole('radio', { name: 'Cup' }));
    expect(getBotAppearance('alpha')).toMatchObject({ persona: 'desk-cup' });
    expect(getBotAppearance('alpha').photoDataUrl).toBeUndefined();
  });

  it('shows storage write errors without changing the identity', async () => {
    installIdentityApi();
    const panel = await openIsolatedIdentity();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage is full');
    });
    fireEvent.change(panel.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'New name' },
    });
    fireEvent.blur(panel.getByRole('textbox', { name: 'Name' }));
    expect(panel.getByRole('alert').textContent).toBe('Storage is full');
    expect(screen.getByLabelText('Current identity').textContent).toBe('Alpha');
  });

  it('reports catalog failures and retries when Settings reopens', async () => {
    const { listModelOptions } = installIdentityApi();
    listModelOptions.mockRejectedValueOnce(new Error('Catalog offline'));
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.selectedProfile).toBe('alpha'));
    act(() => result.current.setDrawerTab('settings'));
    await waitFor(() => expect(result.current.modelState.error).toBe('Catalog offline'));
    expect(result.current.modelState.loading).toBe(false);
    act(() => result.current.setDrawerTab(null));
    act(() => result.current.setDrawerTab('settings'));
    await waitFor(() => expect(result.current.modelState.selection?.model).toBe('small'));
    expect(result.current.modelState.error).toBeNull();
    listModelOptions.mockResolvedValueOnce(modelCatalog('beta'));
    act(() => result.current.setDrawerTab(null));
    act(() => result.current.setDrawerTab('settings'));
    await waitFor(() => expect(result.current.modelState.error).toMatch(/profile/i));
  });
  it('customizes a session-backed group without renaming or recoloring its direct Bot', async () => {
    installIdentityApi();
    Object.assign(window.electronAPI.oriaCore, {
      listSessions: vi.fn(async () => [
        {
          sessionId: 'team',
          storedSessionId: 'team',
          profile: 'alpha',
          title: 'Alpha team',
          workspaceKind: 'projectless',
          projectId: null,
          cwd: null,
          parentSessionId: null,
          archived: false,
          pinned: false,
          semanticArchive: null,
          updatedAt: null,
          source: 'group',
        },
      ]),
    });
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.allCards).toHaveLength(3));
    act(() =>
      result.current.selectBot(result.current.allCards.find((card) => card.sessionId === 'team')!)
    );
    act(() =>
      result.current.updateBotAppearance({
        displayName: 'Research team',
        persona: 'sky-moon',
        paletteName: 'cobalt-sky',
      })
    );
    expect(result.current.selectedBot).toMatchObject({
      displayName: 'Research team',
      appearance: { persona: 'sky-moon', palette: { name: 'cobalt-sky' } },
    });
    expect(result.current.allCards.find((card) => card.id === 'profile:alpha')?.displayName).toBe(
      'Alpha'
    );
    expect(getBotAppearance('group:team')).toMatchObject({
      displayName: 'Research team',
      persona: 'sky-moon',
    });
    expect(getBotAppearance('alpha').displayName).toBeUndefined();
    act(() => result.current.randomizeBotAppearance());
    expect(getBotAppearance('alpha').persona).toBe(defaultObjectCompanion('alpha'));
    act(() => result.current.selectProfile('alpha'));
    expect(result.current.selectedBot?.displayName).toBe('Alpha');
    await waitFor(() => expect(result.current.thread.loading).toBe(false));
  });
});
