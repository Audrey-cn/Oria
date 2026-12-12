import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../src/types';
// Top nav is the sidebar's extensibility surface (batch-1: nav rows replaced
// the capability-center button); footer menu hosts the hubs entry.
import { SidebarHeader } from '../../src/widgets/codex-shell';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { i18n as settingsI18n } from '../../src/widgets/settings-shell/model/i18n';

const settings = { language: 'en' } as AppSettings;
let renderer: RenderedTree | undefined;

function nodeText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : nodeText(child)))
    .join('');
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  useSidebarStore.setState({
    chatSearchOpen: false,
    isActivityMode: false,
    activityFilter: 'all',
    isUserMenuOpen: false,
  });
  vi.unstubAllGlobals();
});

describe('sidebar top navigation (新对话 + 记忆星图 + 自动化/扩展中心 nav rows)', () => {
  it.each(['en', 'zh'] as const)(
    'renders a compact navigation header in order in %s',
    (language) => {
      const html = renderToStaticMarkup(
        <SidebarHeader
          settings={{ ...settings, language }}
          needsAttention
          onNew={vi.fn()}
          onOpenAutomations={vi.fn()}
          onOpenPlugins={vi.fn()}
        />
      );

      expect(html).not.toContain('data-sidebar-brand-row');
      expect(html).not.toContain('data-sidebar-search-trigger');
      expect(html).not.toContain('data-sidebar-activity-trigger');
      expect(html).toContain(`${language === 'zh' ? '侧栏导航' : 'Sidebar navigation'}`);
      expect(html).not.toContain('data-sidebar-capability-link');
      expect(html).not.toContain(language === 'zh' ? '能力中心' : 'Capability Center');
      expect(html).not.toContain('Codex');

      const newIndex = html.indexOf(language === 'zh' ? '新对话' : 'New chat');
      const starmapIndex = html.indexOf(language === 'zh' ? '记忆星图' : 'Memory Starmap');
      const automationsIndex = html.indexOf(language === 'zh' ? '自动化' : 'Automations');
      const pluginsIndex = html.indexOf(language === 'zh' ? '扩展中心' : 'Extensions');
      const indexes = [newIndex, starmapIndex, automationsIndex, pluginsIndex];
      expect(indexes.every((index) => index >= 0)).toBe(true);
      expect(indexes).toEqual([...indexes].sort((left, right) => left - right));
    }
  );

  it('calls the three navigation handlers independently', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    vi.stubGlobal('document', {
      querySelector: vi.fn(() => null),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const onNew = vi.fn();
    const onOpenAutomations = vi.fn();
    const onOpenPlugins = vi.fn();
    act(() => {
      renderer = create(
        <SidebarHeader
          settings={settings}
          needsAttention
          onNew={onNew}
          onOpenAutomations={onOpenAutomations}
          onOpenPlugins={onOpenPlugins}
        />
      );
    });

    const buttons = renderer!.root.findAllByType('button');
    act(() => buttons.find((button) => nodeText(button).startsWith('New chat'))!.props.onClick());
    act(() => buttons.find((button) => nodeText(button) === 'Automations')!.props.onClick());
    act(() => buttons.find((button) => nodeText(button) === 'Extensions')!.props.onClick());

    expect(onNew).toHaveBeenCalledOnce();
    expect(useSidebarStore.getState()).toMatchObject({
      chatSearchOpen: false,
      isActivityMode: false,
      activityFilter: 'all',
    });
    expect(onOpenAutomations).toHaveBeenCalledOnce();
    expect(onOpenPlugins).toHaveBeenCalledOnce();
  });

  it('shows the automations unread dot only when automationsUnreadActivity', () => {
    const withDot = renderToStaticMarkup(
      <SidebarHeader settings={settings} automationsUnreadActivity onNew={vi.fn()} />
    );
    expect(withDot).toContain('data-sidebar-automations-dot');
    expect(withDot.match(/data-sidebar-automations-dot/g)).toHaveLength(1);

    const withoutDot = renderToStaticMarkup(<SidebarHeader settings={settings} onNew={vi.fn()} />);
    expect(withoutDot).not.toContain('data-sidebar-automations-dot');
  });
});

describe('careful: no single sidebar link regresses into settings-language drift', () => {
  it('describes Settings as an overview linking to the primary capability center', () => {
    expect(settingsI18n.en.capabilitiesDesc).toContain('overview');
    expect(settingsI18n.en.capabilitiesDesc).toContain('Capability Center');
    expect(settingsI18n.zh.capabilitiesDesc).toContain('侧边栏');
    expect(settingsI18n.zh.capabilitiesDesc).toContain('能力中心');
  });
});
