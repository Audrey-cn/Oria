/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CreatePullRequestDialog,
  type CreatePrInput,
  type CreatePrOutcome,
} from '../../src/widgets/codex-shell/ui/CreatePullRequestDialog';
import type { EnvironmentSummarySnapshot } from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';
import { useAppStore } from '../../src/stores/useAppStore';

function snapshotWith(overrides: Partial<EnvironmentSummarySnapshot>): EnvironmentSummarySnapshot {
  return {
    state: 'ready',
    isRepository: true,
    branch: 'feature/x',
    defaultBranch: 'main',
    originUrl: null,
    compareUrl: null,
    fileCount: 0,
    stagedFileCount: 0,
    additions: 0,
    deletions: 0,
    ghReady: true,
    pullRequest: null,
    ...overrides,
  };
}

describe('CreatePullRequestDialog', () => {
  const initialSettings = useAppStore.getState().settings;
  let root: Root;
  let host: HTMLDivElement;
  let onCreate: ReturnType<
    typeof vi.fn<[(input: CreatePrInput) => Promise<CreatePrOutcome> | void]>
  >;
  let onOpenUrl: ReturnType<typeof vi.fn>;
  let onClose: ReturnType<typeof vi.fn>;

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
    document.body.append(host);
    root = createRoot(host);
    onCreate = vi.fn(async () => ({ ok: true, url: 'https://github.com/acme/tool/pull/9' }));
    onOpenUrl = vi.fn();
    onClose = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    useAppStore.setState({ settings: initialSettings });
  });

  async function render(props: {
    snapshot?: EnvironmentSummarySnapshot;
    language?: 'zh' | 'en';
    isOpen?: boolean;
  }) {
    await act(async () => {
      root.render(
        <CreatePullRequestDialog
          isOpen={props.isOpen ?? true}
          onClose={onClose}
          language={props.language ?? 'zh'}
          snapshot={props.snapshot ?? snapshotWith({})}
          onCreate={onCreate}
          onOpenUrl={onOpenUrl}
        />
      );
    });
    return host.innerHTML;
  }

  function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('renders the mirrored zh form: title, fields, branch row, buttons', async () => {
    const html = await render({});
    expect(html).toContain('创建 PR');
    expect(html).toContain('新分支');
    expect(html).toContain('feature/x');
    expect(html).toContain('→');
    expect(html).toContain('main');
    expect(html).toContain('标题');
    expect(html).toContain('描述（留空将自动生成）');
    expect(html).toContain('创建草稿 PR');
    expect(html).toContain('创建拉取请求');
    expect(html).toContain('取消');
  });

  it('mirrors the labels in English', async () => {
    const html = await render({ language: 'en' });
    expect(html).toContain('Create PR');
    expect(html).toContain('New branch');
    expect(html).toContain('feature/x');
    expect(html).toContain('→');
    expect(html).toContain('>main<');
    expect(html).toContain('Description (leave empty to generate)');
    expect(html).toContain('Create draft PR');
    expect(html).toContain('Create PR');
  });

  it('submits an empty title/body as undefined so gh --fill generates them', async () => {
    await render({});
    const confirm = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建拉取请求')
    );
    await act(async () => confirm?.click());
    expect(onCreate).toHaveBeenCalledWith({ title: undefined, body: undefined, draft: false });
  });

  it('shows saved PR guidance without inserting instructions into the PR body', async () => {
    useAppStore.setState({
      settings: {
        ...initialSettings,
        gitPrInstructions: 'Explain the user impact and validation.',
      },
    });
    await render({ language: 'en' });
    expect(host.textContent).toContain('Explain the user impact and validation.');
    const textarea = host.querySelector('textarea')!;
    expect(textarea.value).toBe('');
    const hint = document.getElementById(textarea.getAttribute('aria-describedby')!);
    expect(hint?.textContent).toContain('Explain the user impact and validation.');
    await act(async () =>
      Array.from(host.querySelectorAll('button'))
        .find((button) => button.textContent === 'Create PR')
        ?.click()
    );
    expect(onCreate).toHaveBeenCalledWith({
      title: undefined,
      body: undefined,
      draft: initialSettings.gitCreateDraftPrDefault,
    });
  });

  it('passes typed title/body (trimmed) and the draft flag', async () => {
    await render({});
    const titleInput = host.querySelector('input')!;
    const bodyArea = host.querySelector('textarea')!;
    await act(async () => setValue(titleInput, '  Add X  '));
    await act(async () => setValue(bodyArea, 'Closes #1'));
    const draft = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建草稿 PR')
    );
    await act(async () => draft?.click());
    expect(onCreate).toHaveBeenCalledWith({ title: 'Add X', body: 'Closes #1', draft: true });
  });

  it('shows the loading label and disables buttons while creating', async () => {
    let resolve!: (value: CreatePrOutcome) => void;
    onCreate.mockImplementation(() => new Promise<CreatePrOutcome>((r) => (resolve = r)));
    await render({});
    const confirm = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建拉取请求')
    );
    await act(async () => confirm?.click());
    const html = host.innerHTML;
    expect(html).toContain('正在创建 PR…');
    const confirmNow = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('正在创建 PR…')
    );
    expect(confirmNow?.hasAttribute('disabled')).toBe(true);
    const draftNow = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建草稿 PR')
    );
    expect(draftNow?.hasAttribute('disabled')).toBe(true);
    await act(async () => resolve({ ok: true, url: 'https://github.com/acme/tool/pull/9' }));
    expect(host.innerHTML).toContain('已为 feature/x 创建 拉取请求');
  });

  it('opens the created PR in the browser from the success view', async () => {
    await render({});
    const confirm = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建拉取请求')
    );
    await act(async () => confirm?.click());
    await act(async () => {
      const open = Array.from(host.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('在浏览器中打开 PR')
      );
      open?.click();
    });
    expect(onOpenUrl).toHaveBeenCalledWith('https://github.com/acme/tool/pull/9');
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the form and surfaces the typed error when creation fails', async () => {
    onCreate.mockResolvedValue({ ok: false, error: 'gh pr create failed' });
    await render({});
    const confirm = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建拉取请求')
    );
    await act(async () => confirm?.click());
    const html = host.innerHTML;
    expect(html).toContain('无法创建拉取请求');
    expect(html).toContain('gh pr create failed');
    expect(html).toContain('创建拉取请求');
    const draft = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('创建草稿 PR')
    );
    expect(draft?.hasAttribute('disabled')).toBe(false);
  });

  it('replaces the form with the install-gh gate when gh is unavailable', async () => {
    const html = await render({ snapshot: snapshotWith({ ghReady: false }) });
    expect(html).toContain('安装 GitHub CLI (gh) 以创建 PR');
    expect(html).not.toContain('描述（留空将自动生成）');
    expect(html).not.toContain('创建草稿 PR');
  });

  it('shows the switch-branch gate on the default branch', async () => {
    const html = await render({ snapshot: snapshotWith({ branch: 'main' }) });
    expect(html).toContain('在创建 PR 前先检出功能分支');
    expect(html).not.toContain('创建草稿 PR');
  });

  it('shows the branch-missing gate without a branch', async () => {
    const html = await render({ snapshot: snapshotWith({ branch: '', ghReady: true }) });
    expect(html).toContain('分支信息不可用');
  });

  it('resets title/body/outcome when reopened', async () => {
    await render({});
    const titleInput = host.querySelector('input')!;
    await act(async () => setValue(titleInput, '  Draft title  '));
    await act(async () => {
      root.render(
        <CreatePullRequestDialog
          isOpen={false}
          onClose={onClose}
          language="zh"
          snapshot={snapshotWith({})}
          onCreate={onCreate}
          onOpenUrl={onOpenUrl}
        />
      );
    });
    expect(host.innerHTML).not.toContain('Draft title');
    await act(async () => {
      root.render(
        <CreatePullRequestDialog
          isOpen={true}
          onClose={onClose}
          language="zh"
          snapshot={snapshotWith({})}
          onCreate={onCreate}
          onOpenUrl={onOpenUrl}
        />
      );
    });
    const input = host.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('');
  });
});
