import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { dispatchComposerDiagnostic } from '../../src/shared/events/workbenchEvents';

function Composer({ sessionId = 's' }: { sessionId?: string }) {
  const [input, setInput] = useState('Existing draft');
  return (
    <InputArea
      sessionId={sessionId}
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
      onOpenSettings={() => undefined}
      onStop={() => true}
      onSteer={() => true}
    />
  );
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('electronAPI', {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench diagnostics composer bridge', () => {
  it('appends terminal/browser diagnostics, preserves draft and focuses the matching composer', async () => {
    render(<Composer />);
    act(() => {
      dispatchComposerDiagnostic({ sessionId: 'other', summary: 'Wrong session' });
    });
    const input = document.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
    expect(input.value).toBe('Existing draft');
    await act(async () => {
      dispatchComposerDiagnostic({ sessionId: 's', summary: '[Terminal]\nError: build failed' });
      dispatchComposerDiagnostic({ sessionId: 's', summary: '[Browser]\nTypeError: broken' });
    });
    expect(input.value).toBe(
      'Existing draft\n\n[Terminal]\nError: build failed\n\n[Browser]\nTypeError: broken'
    );
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(input.value.length);
    expect(screen.queryByText('Wrong session')).toBeNull();
  });
});
