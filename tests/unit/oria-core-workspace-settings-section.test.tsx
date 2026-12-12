import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceSettingsSection } from '../../src/widgets/settings-shell/ui/WorkspaceSettingsSection';

afterEach(() => vi.unstubAllGlobals());

describe('WorkspaceSettingsSection', () => {
  it('omits the editor without a complete default project directory bridge', () => {
    vi.stubGlobal('window', {
      electronAPI: { modelSettings: { getDefaultProjectDir: vi.fn() } },
    });
    expect(renderToStaticMarkup(<WorkspaceSettingsSection language="en" />)).toBe('');
  });

  it.each([
    ['en', 'Default project directory'],
    ['zh', '默认项目目录'],
  ] as const)(
    'exposes the default directory and internalizes workspace parameters in %s',
    async (language, title) => {
      const getWorkspaceConfig = vi.fn();
      const getDefaultProjectDir = vi.fn(async () => ({
        dir: '/projects',
        defaultLabel: '~/Projects',
      }));
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: { getWorkspaceConfig },
          modelSettings: {
            getDefaultProjectDir,
            setDefaultProjectDir: vi.fn(),
            pickDefaultProjectDir: vi.fn(),
          },
        },
      });
      let renderer!: RenderedTree;
      await act(async () => {
        renderer = create(<WorkspaceSettingsSection language={language} />);
      });
      const markup = JSON.stringify(renderer.toJSON());
      expect(markup).toContain(title);
      expect(markup).toContain('/projects');
      expect(markup).not.toContain('data-workspace-field');
      expect(getWorkspaceConfig).not.toHaveBeenCalled();
      expect(getDefaultProjectDir).toHaveBeenCalledOnce();
      act(() => renderer.unmount());
    }
  );
});
