/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';

describe('summary panel add-source bridge', () => {
  let root: Root;
  let host: HTMLDivElement;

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
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('adds files selected from the summary Sources action to the matching composer draft', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        filesystem: {
          selectFiles: vi.fn(async () => [
            { id: 'attachment:panel-reference', filename: 'panel-reference.png' },
          ]),
        },
      },
    });

    await act(async () => {
      root.render(
        <InputArea
          sessionId="session-add-source"
          input=""
          isResponding={false}
          modelProvider="openai"
          modelName="codex"
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages
          agentStatus="configured"
          capabilities={{ runningSubmit: 'queue', attachments: true, goal: false }}
          onInputChange={() => undefined}
          onSend={() => true}
          onOpenSettings={() => undefined}
          onStop={() => true}
          onSteer={() => true}
        />
      );
    });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('new-cc:composer:add-sources', {
          detail: { sessionId: 'session-add-source' },
        })
      );
    });

    expect(host.textContent).toContain('panel-reference.png');
  });
});
