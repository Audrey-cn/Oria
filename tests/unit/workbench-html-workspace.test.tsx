import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { dispatchComposerDiagnostic } from '../../src/shared/events/workbenchEvents';
import type { AgentRunEvent } from '../../src/entities/run';

const target = {
  kind: 'file' as const,
  source: '/tmp/session-scratch/demo.html',
  label: 'demo.html',
  path: '/tmp/session-scratch/demo.html',
  previewKind: 'text' as const,
  language: 'html',
  content: '<button onclick="missing()">Click</button>',
  byteSize: 40,
  truncated: false,
};
const tab = {
  id: 'scratch-preview',
  kind: 'preview' as const,
  title: 'demo.html',
  source: 'manual' as const,
  closable: true,
  createdAt: 0,
  updatedAt: 0,
};
const changesTab = { ...tab, id: 'changes', kind: 'changes' as const, title: 'Changes' };
const noop = () => undefined;
const props = {
  sessionId: 's',
  cwd: null,
  language: 'en' as const,
  state: {
    activeView: 'preview' as const,
    previewTabs: [{ id: tab.id, label: target.label, target }],
    activePreviewId: tab.id,
    agentTerminals: [],
    activeTerminalId: null,
  },
  tabs: [changesTab, tab],
  activeTabId: tab.id,
  width: 420,
  minWidth: 240,
  maxWidth: 720,
  closeThreshold: 216,
  isFullWidth: false,
  workspaceAvailable: false,
  onWidthChange: noop,
  onRequestClose: noop,
  onActivateTab: noop,
  onCloseTab: noop,
  onSelectTerminal: noop,
  onCloseTerminal: noop,
  onOpenPreview: async () => undefined,
};
function Composer() {
  const [input, setInput] = useState('Draft');
  return (
    <InputArea
      sessionId="s"
      input={input}
      onInputChange={setInput}
      isResponding={false}
      modelProvider="openai"
      modelName="codex"
      mode="agent"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      onSend={() => true}
      onOpenSettings={noop}
      onStop={() => true}
      onSteer={() => true}
    />
  );
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      readWorkspaceChanges: vi.fn(async () => ({ rootPath: '/workspace', changedFiles: [] })),
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench HTML and live change count integration', () => {
  it('opens resolved scratch HTML without a project and sends captured errors to the real composer', async () => {
    render(
      <>
        <Composer />
        <OriaCoreDesktopWorkspace
          {...props}
          onSendToAI={(summary) => dispatchComposerDiagnostic({ sessionId: 's', summary })}
        />
      </>
    );
    await act(async () => {});
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="demo.html"]')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const channel = new DOMParser()
      .parseFromString(frame.srcdoc, 'text/html')
      .querySelector('[data-oria-core-local-html-bridge]')!
      .getAttribute('data-oria-core-local-html-bridge');
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'null',
          source: frame.contentWindow,
          data: {
            type: 'oria-core-local-html-console',
            channel,
            message: 'missing is not defined',
            line: 1,
          },
        })
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send console errors to AI' }));
    const input = document.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
    expect(input.value).toContain('Draft\n\n');
    expect(input.value).toContain('missing is not defined');
    expect(input.value).toContain(target.path);
    expect(document.activeElement).toBe(input);
    await act(async () => {});
  });

  it('promotes the authorized local file through the Workbench browser-tab action', async () => {
    const url = 'http://127.0.0.1:49123/token/demo.html';
    const resolvePreviewTarget = vi.fn(async () => ({
      kind: 'url',
      url,
      label: target.label,
      source: target.path,
    }));
    Object.assign(window.electronAPI.oriaCore, { resolvePreviewTarget });
    const onOpenPreview = vi.fn(async () => {});
    render(
      <OriaCoreDesktopWorkspace
        {...props}
        cwd="/workspace"
        workspaceAvailable
        onOpenPreview={onOpenPreview}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open project preview' }));
    await waitFor(() => expect(onOpenPreview).toHaveBeenCalledWith(url));
    expect(resolvePreviewTarget).toHaveBeenCalledExactlyOnceWith({
      sessionId: 's',
      target: target.path,
      preferBrowser: true,
    });
  });

  it('refreshes the visible Changes badge from tool completion while another tab is selected', async () => {
    const read = vi.mocked(window.electronAPI.oriaCore.readWorkspaceChanges);
    read.mockResolvedValue({
      rootPath: '/workspace',
      changedFiles: [{ path: 'src/a.ts', kind: 'modified' }],
    } as Awaited<ReturnType<typeof read>>);
    const countChanged = vi.fn();
    const { rerender } = render(
      <OriaCoreDesktopWorkspace {...props} onChangesCountChange={countChanged} />
    );
    await waitFor(() => expect(screen.getByLabelText('1 changed files')).toBeTruthy());
    read.mockResolvedValue({ rootPath: '/workspace', changedFiles: [] } as Awaited<
      ReturnType<typeof read>
    >);
    const runEvents: AgentRunEvent[] = [
      {
        id: 'write',
        sessionId: 's',
        title: 'write_file',
        toolName: 'write_file',
        kind: 'tool',
        status: 'complete',
        timestamp: new Date(),
      },
    ];
    rerender(
      <OriaCoreDesktopWorkspace
        {...props}
        runEvents={runEvents}
        onChangesCountChange={countChanged}
      />
    );
    await waitFor(() => expect(screen.queryByLabelText('1 changed files')).toBeNull());
    await waitFor(() => expect(countChanged).toHaveBeenLastCalledWith(0));
  });
});
