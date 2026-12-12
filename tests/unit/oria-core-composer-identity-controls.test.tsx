// @vitest-environment jsdom

import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { create, type RenderedTree } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerIdentityControls } from '../../src/modules/oria-shell/components/ComposerIdentityControls';
import type { OriaCoreComposerWorkspaceOption } from '../../src/modules/oria-shell/model/oriaCoreComposerIdentity';
import { resolveOriaCoreComposerIdentity } from '../../src/modules/oria-shell/model/oriaCoreComposerIdentity';

const workspaces: OriaCoreComposerWorkspaceOption[] = [
  {
    key: 'launch\0alpha\0/clients/alpha/app',
    projectId: 'alpha',
    name: 'app',
    path: '/clients/alpha/app',
    profile: null,
  },
  {
    key: 'work\0beta\0/clients/beta/app',
    projectId: 'beta',
    name: 'app',
    path: '/clients/beta/app',
    profile: 'work',
  },
  {
    key: 'work\0docs\0/teams/docs',
    projectId: 'docs',
    name: 'docs',
    path: '/teams/docs',
    profile: 'work',
  },
];

function controls(overrides: Partial<Parameters<typeof ComposerIdentityControls>[0]> = {}) {
  return (
    <ComposerIdentityControls
      language="en"
      editable
      authorityKey="draft-1"
      selectedWorkspace={null}
      workspaces={workspaces}
      onSelectWorkspace={vi.fn()}
      onAddProject={vi.fn()}
      {...overrides}
    />
  );
}

function InteractiveControls({
  initialWorkspace = null,
  onSelectWorkspace,
}: {
  initialWorkspace?: OriaCoreComposerWorkspaceOption | null;
  onSelectWorkspace: (workspace: OriaCoreComposerWorkspaceOption | null) => void;
}) {
  const [workspace, setWorkspace] = useState<OriaCoreComposerWorkspaceOption | null>(
    initialWorkspace
  );
  return controls({
    selectedWorkspace: workspace,
    onSelectWorkspace: (next) => {
      setWorkspace(next);
      onSelectWorkspace(next);
    },
  });
}

function mustFind<T extends Element>(container: ParentNode, selector: string): T {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error(`Missing DOM element: ${selector}`);
  return element;
}

function workspaceOption(container: ParentNode, path: string): HTMLButtonElement {
  const option = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[data-oria-core-workspace-option]')
  ).find((candidate) => candidate.textContent?.includes(path));
  if (!option) throw new Error(`Missing Workspace option for path: ${path}`);
  return option;
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function key(element: Element, value: string) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
  });
}

function enterText(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Hermes Composer identity controls', () => {
  let renderer: RenderedTree | undefined;
  let domRoot: Root | undefined;
  let domContainer: HTMLDivElement | undefined;

  function renderDom(node: ReactNode) {
    domContainer = document.createElement('div');
    document.body.append(domContainer);
    domRoot = createRoot(domContainer);
    act(() => domRoot!.render(node));
    return domContainer;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    act(() => domRoot?.unmount());
    renderer = undefined;
    domRoot = undefined;
    domContainer?.remove();
    domContainer = undefined;
    vi.unstubAllGlobals();
  });

  it('renders only the content-sized Workspace selector', () => {
    const container = renderDom(controls({ selectedWorkspace: workspaces[2] }));
    const group = mustFind(container, '[data-oria-core-composer-identity]');
    expect(group.classList.contains('gap-2')).toBe(true);
    expect(group.classList.contains('justify-start')).toBe(true);
    const wrapper = mustFind(group, '[data-oria-core-workspace-trigger]').parentElement!;
    expect(wrapper.classList.contains('flex-[0_1_auto]')).toBe(true);
    expect(group.querySelectorAll('button')).toHaveLength(1);
    expect(group.querySelector('[data-oria-core-agent-trigger]')).toBeNull();
  });

  it.each([
    // C2-3 R1：空态触发器 aria/title = chooseProjectAccessibleLabel/selectProjectTooltip。
    [
      'en' as const,
      'No project · Recent',
      "Don't work in a project",
      'Choose project',
      'Select a project to run your chat in',
    ],
    ['zh' as const, '无项目 · 最近', '不在项目中工作', '选择项目', '选择一个项目来运行聊天'],
  ])(
    'shows projectless as a first-class %s Workspace choice (R1 menu action label)',
    async (language, label, actionLabel, emptyAria, emptyTitle) => {
      const html = renderToStaticMarkup(controls({ language }));

      expect(html).toContain(`>${label}<`);
      expect(html).toContain(`aria-label="${emptyAria}"`);
      expect(html).toContain(`title="${emptyTitle}"`);
      await act(async () => {
        renderer = create(controls({ language }));
      });
      await act(async () => {
        renderer.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
      });
      expect(
        renderer.root.findByProps({ 'data-oria-core-workspace-option': 'projectless' })
      ).toBeTruthy();
      // C1-6 R1：菜单项文案 = Codex home.localProjectToChatProjectlessAction 逐字；
      // 触发器空态显示（label）保持 New CC 自有 无项目 · 最近 / No project · Recent。
      expect(JSON.stringify(renderer.toJSON())).toContain(actionLabel);
    }
  );

  it('shows distinguishing paths for duplicate project names', () => {
    const html = renderToStaticMarkup(
      controls({ selectedWorkspace: workspaces[0], editable: false })
    );

    // C2-3：已选态触发器 aria/title = changeProjectAccessibleLabel/changeProjectTooltip；
    // {name} 走 selectedWorkspaceLabel（重名消歧带路径）。
    expect(html).toContain('aria-label="Change project: app · /clients/alpha/app"');
    expect(html).toContain('title="Change the project for this chat"');
    expect(html).toContain('>app · /clients/alpha/app<');
  });

  it('keeps a durable out-of-catalog Workspace distinguishable from a same-name project', () => {
    const html = renderToStaticMarkup(
      controls({
        editable: false,
        workspaces: [workspaces[0]],
        selectedWorkspace: {
          key: 'archive\0app\0/archive/app',
          projectId: 'archived-app',
          name: 'app',
          path: '/archive/app',
          profile: null,
        },
      })
    );

    expect(html).toContain('aria-label="Change project: app · /archive/app"');
    expect(html).toContain('>app · /archive/app<');
  });

  it('shows exact path for a durable out-of-catalog Workspace without a name collision', () => {
    const identity = resolveOriaCoreComposerIdentity({
      session: {
        sessionId: 'durable-public',
        storedSessionId: 'durable-stored',
        parentSessionId: null,
        title: 'Durable',
        workspaceKind: 'project',
        projectId: 'raw-archive',
        cwd: '/archive/app',
        profile: 'work',
        updatedAt: '2026-08-21T12:00:00.000Z',
        pinned: false,
        semanticArchive: null,
      },
      projects: [],
      hasCommittedMessages: true,
      hasHandoffContext: false,
      selectedWorkspace: undefined,
      selectedProfile: undefined,
    });
    const html = renderToStaticMarkup(
      controls({
        editable: identity.editable,
        selectedWorkspace: identity.workspace,
        workspaces: [],
      })
    );

    expect(html).toContain('aria-label="Change project: app · /archive/app"');
    expect(html).toContain('>app · /archive/app<');
  });

  it.each([
    ['DOCS', ['/teams/docs'], ['/clients/alpha/app', '/clients/beta/app']],
    ['/CLIENTS/BETA', ['/clients/beta/app'], ['/clients/alpha/app', '/teams/docs']],
  ])('filters Workspace rows by name or full path for %s', async (query, shown, hidden) => {
    await act(async () => {
      renderer = create(controls());
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
    });
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-oria-core-workspace-search': true })
        .props.onChange({ target: { value: query } });
    });
    const json = JSON.stringify(renderer!.toJSON());

    for (const value of shown) expect(json).toContain(value);
    for (const value of hidden) expect(json).not.toContain(value);
  });

  it.each([
    ['en' as const, 'No projects found'],
    ['zh' as const, '未找到项目'],
  ])(
    'shows localCwdDropdown.noProjectsFound only while no row matches (%s)',
    async (language, emptyText) => {
      await act(async () => {
        renderer = create(controls({ language }));
      });
      await act(async () => {
        renderer!.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
      });
      await act(async () => {
        renderer!.root
          .findByProps({ 'data-oria-core-workspace-search': true })
          .props.onChange({ target: { value: 'ZZZ-NO-MATCH' } });
      });
      // C2-3 R1：noProjectsFound（未找到项目 / No projects found）——Codex 空态行，
      // 与 emptyMessage（查询无结果，未分开取证）双态合并为同一行。
      expect(JSON.stringify(renderer!.toJSON())).toContain(emptyText);
      await act(async () => {
        renderer!.root
          .findByProps({ 'data-oria-core-workspace-search': true })
          .props.onChange({ target: { value: 'DOCS' } });
      });
      expect(JSON.stringify(renderer!.toJSON())).not.toContain(emptyText);
      expect(JSON.stringify(renderer!.toJSON())).toContain('/teams/docs');
    }
  );

  it.each([
    ['en' as const, 'Search projects'],
    ['zh' as const, '搜索项目'],
  ])(
    'renders the localCwdDropdown search placeholder on the Workspace search input (%s)',
    async (language, placeholder) => {
      await act(async () => {
        renderer = create(controls({ language }));
      });
      await act(async () => {
        renderer!.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
      });
      // C2-3 R1：localCwdDropdown.searchPlaceholder。
      expect(
        renderer!.root.findByProps({ 'data-oria-core-workspace-search': true }).props.placeholder
      ).toBe(placeholder);
    }
  );

  it.each([
    ['en' as const, 'Add local project'],
    ['zh' as const, '添加本地项目'],
  ])(
    'renders the localCwdDropdown.addLocalWorkspaceRoot row label (%s)',
    async (language, addLabel) => {
      await act(async () => {
        renderer = create(controls({ language }));
      });
      await act(async () => {
        renderer!.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
      });
      // C2-3 R1：addLocalWorkspaceRoot（添加本地项目 / Add local project），替换 C1-6 自造值
      // addProjectFolder「添加项目文件夹…」。
      expect(JSON.stringify(renderer!.toJSON())).toContain(addLabel);
    }
  );

  it('renders selected-Workspace trigger aria/title in zh (changeProjectAccessibleLabel/changeProjectTooltip)', () => {
    const html = renderToStaticMarkup(
      controls({ language: 'zh', selectedWorkspace: workspaces[2], editable: false })
    );

    expect(html).toContain('aria-label="切换项目：docs"');
    expect(html).toContain('title="更改此聊天的项目"');
  });

  it('invokes Add project without a profile argument', async () => {
    const onAddProject = vi.fn();
    await act(async () => {
      renderer = create(controls({ onAddProject }));
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-oria-core-workspace-trigger': true }).props.onClick();
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-oria-core-add-project': true }).props.onClick();
    });

    expect(onAddProject).toHaveBeenCalledWith();
  });

  it.each(['pointer', 'Enter', ' '])(
    'clears the selected Workspace through the projectless menu action with %s',
    (selection) => {
      const onSelectWorkspace = vi.fn();
      const container = renderDom(
        <InteractiveControls
          initialWorkspace={workspaces[2]}
          onSelectWorkspace={onSelectWorkspace}
        />
      );

      expect(container.querySelectorAll('button')).toHaveLength(1);
      expect(container.querySelector('[data-oria-core-workspace-clear]')).toBeNull();
      const trigger = mustFind<HTMLButtonElement>(container, '[data-oria-core-workspace-trigger]');
      click(trigger);
      const projectless = mustFind<HTMLButtonElement>(
        container,
        '[data-oria-core-workspace-option="projectless"]'
      );
      expect(projectless.getAttribute('aria-checked')).toBe('false');
      if (selection === 'pointer') click(projectless);
      else {
        projectless.focus();
        key(projectless, selection);
      }

      expect(onSelectWorkspace).toHaveBeenCalledWith(null);
      expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();
      expect(container.querySelector('[data-oria-core-workspace-clear]')).toBeNull();
      // C2-3：清空后回空态 aria/title（chooseProjectAccessibleLabel/selectProjectTooltip）。
      expect(trigger.getAttribute('aria-label')).toBe('Choose project');
      expect(trigger.getAttribute('title')).toBe('Select a project to run your chat in');
      expect(document.activeElement).toBe(trigger);
    }
  );

  it.each([
    ['pointer', null],
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])(
    'moves focus to Workspace search on %s opening and restores it on Escape',
    (_name, keyName) => {
      const container = renderDom(controls());
      const trigger = mustFind<HTMLButtonElement>(container, '[data-oria-core-workspace-trigger]');
      trigger.focus();

      if (keyName) key(trigger, keyName);
      else click(trigger);

      const search = mustFind<HTMLInputElement>(container, '[data-oria-core-workspace-search]');
      expect(document.activeElement).toBe(search);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      key(search, 'Escape');
      expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    }
  );

  it.each([
    ['ArrowDown', 'projectless'],
    ['ArrowUp', '/teams/docs'],
  ])('opens Workspace with %s on the expected radio option', (keyName, target) => {
    const container = renderDom(controls());
    const trigger = mustFind<HTMLButtonElement>(container, '[data-oria-core-workspace-trigger]');
    trigger.focus();

    key(trigger, keyName);

    const expected =
      target === 'projectless'
        ? mustFind(container, '[data-oria-core-workspace-option="projectless"]')
        : workspaceOption(container, target);
    expect(document.activeElement).toBe(expected);
    key(document.activeElement!, 'Escape');
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    ['no results', 'missing', ['projectless']],
    ['one result', 'DOCS', ['projectless', '/teams/docs']],
    ['multiple results', '/clients', ['projectless', '/clients/alpha/app', '/clients/beta/app']],
  ])(
    'uses only current %s rows plus Add folder for roving navigation',
    (_name, query, expectedKeys) => {
      const onAddProject = vi.fn();
      const container = renderDom(controls({ onAddProject }));
      const trigger = mustFind<HTMLButtonElement>(container, '[data-oria-core-workspace-trigger]');
      click(trigger);
      const search = mustFind<HTMLInputElement>(container, '[data-oria-core-workspace-search]');
      enterText(search, query);
      const options = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[data-oria-core-workspace-option]')
      );
      expect(
        options.map((option) => {
          if (option.dataset.oriaCoreWorkspaceOption === 'projectless') return 'projectless';
          return workspaces.find((workspace) => option.textContent?.includes(workspace.path))?.path;
        })
      ).toEqual(expectedKeys);
      const first = options[0];
      const last = options.at(-1)!;
      const add = mustFind<HTMLButtonElement>(container, '[data-oria-core-add-project]');

      key(search, 'ArrowDown');
      expect(document.activeElement).toBe(first);
      key(first, 'ArrowUp');
      expect(document.activeElement).toBe(add);
      key(add, 'ArrowDown');
      expect(document.activeElement).toBe(first);
      key(first, 'End');
      expect(document.activeElement).toBe(add);
      key(add, 'ArrowUp');
      expect(document.activeElement).toBe(last);
      key(last, 'ArrowDown');
      expect(document.activeElement).toBe(add);
      key(add, 'Home');
      expect(document.activeElement).toBe(first);
      key(first, 'End');
      key(add, 'Enter');

      expect(onAddProject).toHaveBeenCalledWith();
      expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    }
  );

  it('executes Workspace selection with Space and publishes checked state', () => {
    const onSelectWorkspace = vi.fn();
    const container = renderDom(<InteractiveControls onSelectWorkspace={onSelectWorkspace} />);
    const workspaceTrigger = mustFind<HTMLButtonElement>(
      container,
      '[data-oria-core-workspace-trigger]'
    );
    click(workspaceTrigger);
    const workspaceSearch = mustFind<HTMLInputElement>(
      container,
      '[data-oria-core-workspace-search]'
    );
    enterText(workspaceSearch, 'DOCS');
    key(workspaceSearch, 'ArrowDown');
    key(document.activeElement!, 'ArrowDown');
    key(document.activeElement!, ' ');

    expect(onSelectWorkspace).toHaveBeenCalledWith(workspaces[2]);
    expect(document.activeElement).toBe(workspaceTrigger);
    click(workspaceTrigger);
    expect(workspaceOption(container, '/teams/docs').getAttribute('aria-checked')).toBe('true');
    key(mustFind(container, '[data-oria-core-workspace-search]'), 'Escape');
  });

  it('renders committed conversation identities as one disabled read-only Workspace button', () => {
    const html = renderToStaticMarkup(
      controls({ editable: false, selectedWorkspace: workspaces[2] })
    );

    expect(html.match(/data-oria-core-identity-readonly="true"/g)).toHaveLength(1);
    expect(html.match(/disabled=""/g)).toHaveLength(1);
    expect(html).not.toContain('role="menu"');
  });

  it('clears hidden menu, query, and pending focus across read-only authority transitions', () => {
    const container = renderDom(controls());
    const trigger = mustFind<HTMLButtonElement>(container, '[data-oria-core-workspace-trigger]');
    key(trigger, 'ArrowDown');
    const search = mustFind<HTMLInputElement>(container, '[data-oria-core-workspace-search]');
    enterText(search, 'DOCS');

    act(() => domRoot!.render(controls({ editable: false })));
    expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();

    act(() => domRoot!.render(controls({ editable: true })));
    expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();
    click(mustFind(container, '[data-oria-core-workspace-trigger]'));
    expect(mustFind<HTMLInputElement>(container, '[data-oria-core-workspace-search]').value).toBe(
      ''
    );

    act(() => domRoot!.render(controls({ authorityKey: 'draft-2' })));
    expect(container.querySelector('[data-oria-core-identity-menu="workspace"]')).toBeNull();
    expect(document.activeElement).not.toBe(
      container.querySelector('[data-oria-core-workspace-option="projectless"]')
    );
  });
});
