/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexProgressPopover } from '../../src/widgets/codex-shell/ui/CodexProgressPopover';
import { ArtifactCreateMenu } from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';

describe('Codex progress popover surface', () => {
  let root: Root;
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    host = document.createElement('div');
    anchor = document.createElement('button');
    document.body.append(host, anchor);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
    vi.unstubAllGlobals();
  });

  it('uses the same borderless 24px Codex surface as the pinned panel', async () => {
    await act(async () => {
      root.render(
        <CodexProgressPopover
          isOpen
          language="en"
          anchorRef={{ current: anchor }}
          statusDigest={{
            tone: 'idle',
            title: 'Idle',
            highlights: [],
            hiddenCount: 0,
            hasActivity: false,
            hasActionRequired: false,
          }}
          onClose={() => undefined}
        />
      );
    });

    const surface = document.querySelector('[data-codex-summary-popover]');
    expect(surface).not.toBeNull();
    expect(surface?.className).toContain('bg-summary-panel');
    expect(surface?.className).toContain('shadow-summary-panel');
    expect(surface?.className).not.toContain('border-border-subtle');
    expect((surface as HTMLElement).style.borderRadius).toBe('24px');
    // Codex 浮层顶缘：--thread-floating-content-top-inset = 58px（契约 §2.2 fws）
    expect((surface as HTMLElement).style.top).toBe('58px');
  });

  it('pins a null-anchor overlay to the Codex top inset and the workspace right edge', async () => {
    await act(async () => {
      root.render(
        <CodexProgressPopover
          isOpen
          language="en"
          anchorRef={{ current: null }}
          statusDigest={{
            tone: 'idle',
            title: 'Idle',
            highlights: [],
            hiddenCount: 0,
            hasActivity: false,
            hasActionRequired: false,
          }}
          onClose={() => undefined}
        />
      );
    });

    const surface = document.querySelector('[data-codex-summary-popover]');
    expect(surface).not.toBeNull();
    expect((surface as HTMLElement).style.top).toBe('58px');
    // jsdom 下 popover 无布局尺寸（宽度 0）→ 右缘贴齐 = innerWidth(1024) − 16（契约 §2.2 Root right-0）
    expect((surface as HTMLElement).style.left).toBe('1008px');
  });

  it('keeps the summary open while an anchored environment menu is being used', async () => {
    const onClose = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        gitPanel: {
          getSummary: vi.fn(async () => ({
            isRepository: true,
            branch: 'feature/panel',
            defaultBranch: 'main',
            originUrl: null,
            compareUrl: null,
            fileCount: 0,
            stagedFileCount: 0,
            additions: 0,
            deletions: 0,
          })),
          listBranches: vi.fn(async () => ({
            ok: true,
            branches: [
              { name: 'main', current: false },
              { name: 'feature/panel', current: true },
            ],
          })),
        },
      },
    });

    await act(async () => {
      root.render(
        <CodexProgressPopover
          isOpen
          language="en"
          sessionId="session-menu"
          anchorRef={{ current: anchor }}
          statusDigest={{
            tone: 'idle',
            title: 'Idle',
            highlights: [],
            hiddenCount: 0,
            hasActivity: false,
            hasActionRequired: false,
          }}
          onClose={onClose}
        />
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const branch = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[data-environment-summary-row]')
    ).find((button) => button.textContent?.includes('feature/panel'));
    await act(async () => branch?.click());
    const menuItem = document.body.querySelector<HTMLButtonElement>(
      '[data-environment-branch-menu] [role="menuitem"]'
    );
    expect(menuItem).not.toBeNull();

    await act(async () => {
      menuItem?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('restores the artifact trigger title after selecting an item', () => {
    const onCreateArtifact = vi.fn();
    act(() => {
      root.render(
        <ArtifactCreateMenu language="zh" disabled={false} onCreateArtifact={onCreateArtifact} />
      );
    });
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    expect(trigger.getAttribute('title')).toBe('创建文件或站点');

    act(() => trigger.click());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-label')).toBe('创建文件或站点');
    expect(trigger.hasAttribute('title')).toBe(false);

    const option = host.querySelector<HTMLButtonElement>(
      '[data-status-inspector-action="artifact-create-document"]'
    )!;
    act(() => option.click());
    expect(onCreateArtifact).toHaveBeenCalledWith('document');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('title')).toBe('创建文件或站点');
  });
});
