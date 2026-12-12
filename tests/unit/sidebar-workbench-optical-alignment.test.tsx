import { cleanup, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import type { AppSettings } from '../../src/types';
import type { ChatSession, ProjectItem } from '../../src/entities/session';

// Apply the real global navigation overrides after the browser reset. Tailwind
// directives are compiled by Vite; jsdom only needs the matching standard rules.
const globalNavStyles = parse(readFileSync('src/index.css', 'utf8'))
  .nodes.filter(
    (node) => node.type === 'rule' && node.selector.includes('[data-shell-sidebar-header]')
  )
  .map((node) => node.toString())
  .join('\n');

beforeEach(() =>
  useSidebarStore.setState({
    organizeMode: 'projects',
    isActivityMode: false,
    collapsedSections: {},
    collapsedProjects: {},
  })
);
afterEach(cleanup);

// Sum the actual Tailwind padding on the rendered ancestor chain. Unlike
// getBoundingClientRect, this also works without a browser layout engine.
function opticalLeft(element: Element, frame: Element): number {
  let left = 0;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const padding = /(?:^|\s)px-(\d+(?:\.\d+)?)(?:\s|$)/.exec(node.className);
    if (padding) left += Number(padding[1]) * 4;
    if (node.classList.contains('border')) left += 1;
    if (node === frame) return left;
  }
  throw new Error('Row was not inside the sidebar frame');
}

describe('Workbench sidebar optical edge alignment', () => {
  it.each(['en', 'zh'] as const)(
    'aligns all four nav rows, section headers, projects and recent rows (%s)',
    (language) => {
      const project = {
        id: 'p',
        name: 'New-cc',
        rootPath: '/repo',
        createdAt: new Date(0),
        updatedAt: new Date(0),
      } as ProjectItem;
      const session = {
        id: 's',
        title: 'Recent thread',
        messages: [],
        createdAt: new Date(0),
        updatedAt: new Date(0),
        workspaceKind: 'projectless',
        projectId: undefined,
      } as ChatSession;
      const { container } = render(
        <>
          <style>{`button { border: 0; background: transparent; box-shadow: none; }\n${globalNavStyles}`}</style>
          <CodexSidebar
            sessions={[session]}
            projects={[project]}
            currentSessionId=""
            settings={{ language } as AppSettings}
            onSelect={vi.fn()}
            onNew={vi.fn()}
            onOpenSettings={vi.fn()}
            onCreateProject={vi.fn()}
            onSelectProject={vi.fn()}
          />
        </>
      );
      const frame = container.querySelector('[data-shell-sidebar]')!;
      const labels =
        language === 'zh'
          ? ['新对话', '记忆星图', '自动化', '扩展中心']
          : ['New chat', 'Memory Starmap', 'Automations', 'Extensions'];
      const search = screen.getByRole('button', { name: language === 'zh' ? '搜索' : 'Search' });
      expect(frame.querySelector('[data-shell-sidebar-topbar]')?.contains(search)).toBe(true);
      const header = within(container.querySelector('[data-shell-sidebar-header]') as HTMLElement);
      // Nav rows: px-2.5 (10) + frame px-2 (8) = 18 (no border on nav rows)
      for (const label of labels) {
        const button = header.getByRole('button', { name: label });
        expect(opticalLeft(button, frame)).toBe(18);
        expect(getComputedStyle(button).borderTopWidth).toBe('0px');
        expect(getComputedStyle(button).backgroundImage).toBe('none');
        expect(getComputedStyle(button).boxShadow).toBe('none');
      }
      // Conversation rows / sections: px-2.5 (10) + border (1) + frame px-2 (8) = 19
      for (const section of ['projects', 'chats']) {
        expect(
          opticalLeft(container.querySelector(`[data-sidebar-section="${section}"]`)!, frame)
        ).toBe(19);
      }
      const projectRow =
        screen.getByText('New-cc').closest('[data-sidebar-project-row]') ??
        screen.getByText('New-cc').closest('.group');
      expect(opticalLeft(projectRow!, frame)).toBe(19);
      expect(opticalLeft(screen.getByText('Recent thread'), frame)).toBe(19);
    }
  );
});
