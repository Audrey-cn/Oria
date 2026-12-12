import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToolsetsSettingsSection } from '../../src/widgets/settings-shell/ui/ToolsetsSettingsSection';

vi.mock('../../src/shared/ui/Modal', () => ({
  default: ({
    isOpen,
    title,
    children,
    onClose,
  }: {
    isOpen: boolean;
    title?: string;
    children?: React.ReactNode;
    onClose(): void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title} data-toolset-detail-dialog>
        <button type="button" data-toolset-detail-close onClick={onClose} />
        {children}
      </div>
    ) : null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('ToolsetsSettingsSection', () => {
  it('uses one full-width list without a persistent detail pane', async () => {
    const listToolsets = vi.fn(async () => [
      {
        name: 'browser',
        label: '浏览工具',
        description: '网页访问与提取工具。',
        platform: 'cli',
        platformLabel: '命令行',
        enabled: true,
        available: true,
        configured: true,
        tools: ['browser'],
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listToolsets,
          setToolsetEnabled: vi.fn(),
          getToolsetConfig: vi.fn(),
          getToolsetModels: vi.fn(),
          selectToolsetProvider: vi.fn(),
          selectToolsetModel: vi.fn(),
        },
      },
    });

    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = create(<ToolsetsSettingsSection language="zh" />);
    });
    await settle();

    expect(renderer!.root.findByProps({ 'data-toolset-list': true }).props.className).toContain(
      'w-full'
    );
    const stack = renderer!.root.findByProps({ 'data-toolset-list': true });
    expect(stack.findAllByProps({ 'data-settings-row-stack': 'true' })).toHaveLength(1);
    const rows = stack.findAllByProps({ 'data-settings-row': 'default' });
    expect(rows).toHaveLength(1);
    expect(rows[0].findAllByProps({ role: 'switch' })).toHaveLength(1);
    expect(rows[0].findAllByProps({ 'data-tool-status-label': true })).toHaveLength(0);
    expect(renderer!.root.findAll((node) => node.children.includes('已启用'))).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ 'data-toolset-detail-dialog': true })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ 'data-toolset-detail-pane': true })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ role: 'switch' })).toHaveLength(1);
    expect(renderer!.root.findByProps({ role: 'switch' }).props['aria-checked']).toBe(true);
    expect(
      renderer!.root.findAll((node) => node.children.includes('网页访问与提取工具。'))
    ).toHaveLength(0);
    act(() => renderer?.unmount());
  });

  it('opens toolset details from the full non-toggle row surface', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listToolsets: vi.fn(async () => [
            {
              name: 'browser',
              label: '浏览工具',
              description: '网页访问与提取工具。',
              platform: 'cli',
              platformLabel: '命令行',
              enabled: true,
              available: true,
              configured: true,
              tools: ['browser'],
            },
          ]),
          setToolsetEnabled: vi.fn(),
          getToolsetConfig: vi.fn(async () => ({
            name: 'browser',
            label: '浏览工具',
            description: '网页访问与提取工具。',
            hasCategory: true,
            providers: [{ name: 'firecrawl', isActive: true, configured: true }],
            activeProvider: 'firecrawl',
            activeSearchBackend: null,
            activeExtractBackend: null,
          })),
          getToolsetModels: vi.fn(async () => ({
            name: 'browser',
            hasModels: true,
            provider: 'firecrawl',
            plugin: 'browser',
            models: [{ id: 'firecrawl-v2', display: 'Firecrawl V2' }],
            current: 'firecrawl-v2',
            default: 'firecrawl-v2',
          })),
          selectToolsetProvider: vi.fn(),
          selectToolsetModel: vi.fn(),
        },
      },
    });

    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = create(<ToolsetsSettingsSection language="zh" />);
    });
    await settle();
    const row = renderer!.root.findByProps({ 'data-settings-row': 'default' });
    const detailTrigger = row.findByProps({ 'data-toolset-detail-trigger': 'browser' });
    expect(detailTrigger.type).toBe('button');
    expect(detailTrigger.props.className).toContain('absolute');
    expect(detailTrigger.props.className).toContain('inset-0');
    expect(detailTrigger.props['aria-labelledby']).toBeTruthy();
    expect(detailTrigger.props['aria-describedby']).toBeTruthy();
    expect(
      row.findByProps({ id: detailTrigger.props['aria-labelledby'] }).findByType('span').props
        .className
    ).toContain('pointer-events-none');
    expect(row.findByProps({ id: detailTrigger.props['aria-describedby'] }).children).toContain(
      '已配置'
    );
    expect(detailTrigger.findAllByProps({ role: 'switch' })).toHaveLength(0);
    expect(row.findAllByProps({ role: 'switch' })).toHaveLength(1);

    act(() => {
      detailTrigger.props.onClick();
    });
    await settle();

    const dialog = renderer!.root.findByProps({ 'data-toolset-detail-dialog': true });
    expect(dialog.props['aria-label']).toBe('浏览工具');
    expect(
      dialog.findAll((node) => node.children.includes('网页访问与提取工具。'))
    ).not.toHaveLength(0);
    expect(dialog.findByProps({ 'data-toolset-provider': 'firecrawl' })).toBeTruthy();
    expect(dialog.findByProps({ 'data-toolset-model': 'firecrawl-v2' })).toBeTruthy();
    expect(dialog.findAllByProps({ role: 'switch' })).toHaveLength(0);
    act(() => renderer?.unmount());
  });

  it('toggles from the row switch without opening the detail modal', async () => {
    let enabled = false;
    const listToolsets = vi.fn(async () => [
      {
        name: 'browser',
        label: '浏览工具',
        description: '网页访问与提取工具。',
        platform: 'cli',
        platformLabel: '命令行',
        enabled,
        available: true,
        configured: true,
        tools: ['browser'],
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listToolsets,
          setToolsetEnabled: vi.fn(async () => {
            enabled = true;
            return { ok: true, name: 'browser', platform: 'cli', enabled: true };
          }),
          getToolsetConfig: vi.fn(async () => ({
            name: 'browser',
            label: '浏览工具',
            description: '网页访问与提取工具。',
            hasCategory: false,
            providers: [],
            activeProvider: null,
            activeSearchBackend: null,
            activeExtractBackend: null,
          })),
          getToolsetModels: vi.fn(async () => ({
            name: 'browser',
            hasModels: false,
            provider: null,
            plugin: null,
            models: [],
            current: null,
            default: null,
          })),
          selectToolsetProvider: vi.fn(),
          selectToolsetModel: vi.fn(),
        },
      },
    });
    let renderer: RenderedTree | undefined;

    await act(async () => {
      renderer = create(<ToolsetsSettingsSection language="zh" />);
    });
    await settle();
    expect(
      renderer!.root.findByProps({ 'data-toolset-row': 'browser' }).props['data-toolset-enabled']
    ).toBe('false');

    await act(async () => {
      renderer!.root.findByProps({ role: 'switch' }).props.onClick();
    });
    await settle();

    expect(listToolsets).toHaveBeenCalledTimes(2);
    expect(
      renderer!.root.findByProps({ 'data-toolset-row': 'browser' }).props['data-toolset-enabled']
    ).toBe('true');
    expect(renderer!.root.findByProps({ role: 'switch' }).props['aria-checked']).toBe(true);
    expect(renderer!.root.findAllByProps({ 'data-toolset-detail-dialog': true })).toHaveLength(0);
    act(() => renderer?.unmount());
  });
});
