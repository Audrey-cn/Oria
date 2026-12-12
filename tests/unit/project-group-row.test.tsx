// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectItem } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { ProjectGroup } from '../../src/widgets/codex-shell/ui/ProjectGroup';

afterEach(() => {
  useSidebarStore.setState({ collapsedGroups: {} });
  vi.unstubAllGlobals();
});

it('toggles project conversations when the project name is clicked', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const project = { id: 'row-test', name: 'Example project', rootPath: '/example' } as ProjectItem;
  const createSession = vi.fn();
  act(() =>
    root.render(
      <ProjectGroup
        project={project}
        currentSessionId=""
        settings={{ language: 'en' } as AppSettings}
        onSelectProject={vi.fn()}
        onProjectContextMenu={vi.fn()}
        onCreateProjectSession={createSession}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    )
  );
  const name = container.querySelector<HTMLElement>('[data-sidebar-project-title]')!;
  const toggle = name.closest('button')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-sidebar-project-children]')).not.toBeNull();
  act(() => name.click());
  expect(container.querySelector('[data-sidebar-project-children]')).toBeNull();
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  const action = container.querySelector<HTMLButtonElement>(
    'button[aria-label="New chat in this project"]'
  )!;
  act(() => action.click());
  expect(createSession).toHaveBeenCalledWith(project);
  expect(container.querySelector('[data-sidebar-project-children]')).toBeNull();
  act(() => name.click());
  expect(container.querySelector('[data-sidebar-project-children]')).not.toBeNull();
  act(() => root.unmount());
  container.remove();
});
