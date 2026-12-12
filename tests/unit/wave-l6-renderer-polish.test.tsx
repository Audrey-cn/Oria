import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useOriaCorePermissionMode } from '../../src/modules/oria-shell/hooks/useOriaCorePermissionMode';
import { syncTitleBarTheme } from '../../src/shared/lib/titlebarTheme';
import { useFileDrop } from '../../src/widgets/composer/hooks/useFileDrop';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { buildTerminalTheme } from '../../src/widgets/terminal/ui/TerminalView';

const themeProperties = ['--app-bg', '--t9', '--terminal-bg', '--terminal-fg', '--accent'];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const property of themeProperties) {
    document.documentElement.style.removeProperty(property);
  }
});

describe('renderer theme colors', () => {
  it.each([
    {
      mode: 'light',
      background: 'rgb(240, 244, 248)',
      foreground: 'rgba(20, 28, 36, 0.6)',
      backgroundHex: '#f0f4f8',
      foregroundHex: '#141c24',
    },
    {
      mode: 'dark',
      background: 'rgb(20, 28, 36)',
      foreground: 'rgba(240, 244, 248, 0.6)',
      backgroundHex: '#141c24',
      foregroundHex: '#f0f4f8',
    },
  ] as const)('normalizes rgb and rgba in $mode mode', (colors) => {
    const setTitleBarTheme = vi.fn();
    vi.stubGlobal('electronAPI', { setTitleBarTheme });
    const root = document.documentElement;
    root.style.setProperty('--app-bg', colors.background);
    root.style.setProperty('--t9', colors.foreground);
    root.style.setProperty('--terminal-bg', colors.background);
    root.style.setProperty('--terminal-fg', colors.foreground);

    syncTitleBarTheme(colors.mode);
    expect(setTitleBarTheme).toHaveBeenCalledWith({
      background: colors.backgroundHex,
      foreground: colors.foregroundHex,
    });
    expect(buildTerminalTheme(colors.mode)).toMatchObject({
      background: colors.backgroundHex,
      foreground: colors.foreground,
    });
  });

  it.each([
    { mode: 'light', rgb: [234, 232, 230], foreground: '#16181a', background: '#eae8e6' },
    { mode: 'dark', rgb: [22, 24, 26], foreground: '#eae8e6', background: '#16181a' },
  ] as const)('resolves modern CSS in a connected $mode probe', (colors) => {
    const setTitleBarTheme = vi.fn();
    vi.stubGlobal('electronAPI', { setTitleBarTheme });
    const root = document.documentElement;
    const background = 'light-dark(color-mix(in oklch, white, beige), oklch(20% 0.01 220))';
    const foreground = 'from light-dark(#16181a, #eae8e6) h s l';
    root.style.setProperty('--app-bg', background);
    root.style.setProperty('--t9', foreground);
    root.style.setProperty('--terminal-bg', background);
    root.style.setProperty('--terminal-fg', foreground);

    // jsdom has no Chromium rendering pipeline. Simulate the computed style
    // and sRGB canvas conversion, and assert the values sent to both consumers.
    const getComputedStyle = globalThis.getComputedStyle;
    const computedValues = new Set<string>();
    const computedBackground =
      colors.mode === 'light' ? 'oklch(0.93 0.003 60)' : 'oklch(0.2 0.01 220)';
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
      if (!(element instanceof HTMLElement) || element === root) {
        return getComputedStyle(element, pseudo);
      }
      expect(element.parentElement).toBe(root);
      expect(element.style.colorScheme).toBe(colors.mode);
      const expression = element.style.backgroundColor;
      computedValues.add(expression);
      return {
        backgroundColor: expression.startsWith('hsl(')
          ? colors.mode === 'light'
            ? 'rgb(22, 24, 26)'
            : 'rgb(234, 232, 230)'
          : computedBackground,
      } as CSSStyleDeclaration;
    });
    const context = {
      fillStyle: '',
      fillRect: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([...colors.rgb, 255]) })),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D
    );

    syncTitleBarTheme(colors.mode);
    expect(setTitleBarTheme).toHaveBeenCalledWith({
      background: colors.background,
      foreground: colors.foreground,
    });
    expect(buildTerminalTheme(colors.mode)).toMatchObject({
      background: colors.background,
      foreground: colors.foreground,
    });
    expect([...computedValues]).toEqual([
      expect.stringMatching(/^light-dark\(color-mix\(in oklch, .*\), oklch\(/),
      expect.stringMatching(/^hsl\(from light-dark\(.*\) h s l\)$/),
    ]);
    expect(context.fillStyle).toBe(computedBackground);
  });
});

describe('composer file drops', () => {
  it('passes decoded local URI paths without creating synthetic files', () => {
    const onFilesDropped = vi.fn();
    const onFilePathsDropped = vi.fn();
    function DropTarget() {
      const { dragHandlers } = useFileDrop({ onFilesDropped, onFilePathsDropped });
      return <div data-testid="drop-target" {...dragHandlers} />;
    }
    const { getByTestId } = render(<DropTarget />);
    fireEvent.drop(getByTestId('drop-target'), {
      dataTransfer: {
        files: [],
        getData: () =>
          [
            '# Drag payload',
            'https://example.com/report.txt',
            'file:///tmp/bad%ZZ.txt',
            'file://remote.example/share/report.txt',
            'file:///tmp/Quarterly%20Notes%23.txt',
            'file://localhost/tmp/photo.png',
            'file:///C:/workspace/demo/Example%20File.txt',
            'file:///tmp/photo.png',
          ].join('\r\n'),
      },
    });

    expect(onFilePathsDropped).toHaveBeenCalledExactlyOnceWith([
      '/tmp/Quarterly Notes#.txt',
      '/tmp/photo.png',
      'C:/workspace/demo/Example File.txt',
    ]);
    expect(onFilesDropped).not.toHaveBeenCalled();
  });

  it('imports real bytes from a dropped path and reports a rejected path', async () => {
    const readFileDataUrlForAttach = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'File path is outside the workspace.' })
      .mockResolvedValueOnce({
        ok: true,
        dataUrl: 'data:text/plain;base64,bm90ZXM=',
        byteSize: 5,
      });
    const saveClipboardFile = vi
      .fn()
      .mockResolvedValue({ success: true, filePath: 'sha256:notes' });
    vi.stubGlobal('electronAPI', { filesystem: { readFileDataUrlForAttach, saveClipboardFile } });
    const { container, getByText, getByRole } = render(
      <InputArea
        sessionId="session-1"
        input=""
        isResponding={false}
        modelProvider="ollama"
        modelName="example"
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages={false}
        agentStatus="configured"
        capabilities={{ runningSubmit: 'queue', attachments: true, goal: true }}
        onInputChange={vi.fn()}
        onSend={vi.fn()}
        onOpenSettings={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );
    fireEvent.drop(container.querySelector('[data-task-canvas-composer]')!, {
      dataTransfer: {
        files: [],
        getData: () => 'file:///outside.txt\nfile:///workspace/notes.txt',
      },
    });

    await waitFor(() => expect(getByText('notes.txt')).toBeTruthy());
    expect(readFileDataUrlForAttach).toHaveBeenNthCalledWith(1, '/outside.txt', 'session-1');
    expect(readFileDataUrlForAttach).toHaveBeenNthCalledWith(
      2,
      '/workspace/notes.txt',
      'session-1'
    );
    expect(saveClipboardFile).toHaveBeenCalledExactlyOnceWith('notes.txt', 'bm90ZXM=');
    expect(getByRole('alert').textContent).toBe(
      'outside.txt · Could not add the attachment. Check the file and try again.'
    );
  });
});

describe('permission mode runtime recovery', () => {
  it('reloads the active session on each transition to ready', async () => {
    const recoveredMode = { currentModeId: 'accept_edits', availableModes: [] };
    const getPermissionMode = vi
      .fn()
      .mockRejectedValueOnce(new Error('Runtime unavailable'))
      .mockResolvedValue(recoveredMode);
    const unsubscribe = vi.fn();
    let emitStatus: ((status: { state: string }) => void) | undefined;
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getPermissionMode,
        onStatus: (listener: typeof emitStatus) => {
          emitStatus = listener;
          return unsubscribe;
        },
      },
    });
    const reportError = vi.fn();
    const { result, unmount } = renderHook(() =>
      useOriaCorePermissionMode('session-1', reportError)
    );
    await act(async () => {});
    expect(result.current.state).toBeNull();
    expect(reportError).toHaveBeenCalledWith('Runtime unavailable');

    await act(async () => {
      emitStatus?.({ state: 'restarting' });
    });
    expect(getPermissionMode).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitStatus?.({ state: 'ready' });
      emitStatus?.({ state: 'ready' });
    });
    expect(getPermissionMode).toHaveBeenCalledTimes(2);
    expect(getPermissionMode).toHaveBeenLastCalledWith({ sessionId: 'session-1' });
    expect(result.current.state).toEqual(recoveredMode);

    await act(async () => {
      emitStatus?.({ state: 'crashed' });
      emitStatus?.({ state: 'ready' });
    });
    expect(getPermissionMode).toHaveBeenCalledTimes(3);
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
