import '@testing-library/jest-dom/vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCorePermissionMode } from '../../src/modules/oria-shell/hooks/useOriaCorePermissionMode';
import { createOriaCoreTurnControlService } from '../../electron/modules/oria-engine/service-turn-controls';
import type { RunMode } from '../../src/types';
const modes = [
  { id: 'default', name: 'Strict', description: '' },
  { id: 'accept_edits', name: 'Balanced', description: '' },
  { id: 'dont_ask', name: 'Trusted', description: '' },
] as const;
let getPermissionMode: ReturnType<typeof vi.fn>;
let setPermissionMode: ReturnType<typeof vi.fn>;
beforeEach(() => {
  getPermissionMode = vi.fn(async () => ({
    currentModeId: 'dont_ask',
    executionPolicy: 'trusted',
    availableModes: modes,
  }));
  setPermissionMode = vi.fn(async ({ modeId, executionPolicy }) => ({
    currentModeId: modeId,
    executionPolicy,
    availableModes: modes,
  }));
  Object.assign(window, { electronAPI: { oriaCore: { getPermissionMode, setPermissionMode } } });
});
afterEach(cleanup);
function mount(
  runMode: RunMode = 'free',
  sessionId: string | null = 'named-public',
  running = false
) {
  return renderHook(
    ({
      mode,
      id,
      running,
      draftId,
    }: {
      mode: RunMode;
      id: string | null;
      running?: boolean;
      draftId?: string;
    }) =>
      useOriaCorePermissionMode(id, vi.fn(), {
        runMode: mode,
        turnRunning: running ?? false,
        draftId,
      }),
    { initialProps: { mode: runMode, id: sessionId, running } }
  );
}
describe('session execution policy projection', () => {
  it('keeps an existing session policy when the default changes, including during a running turn', async () => {
    const hook = mount('standard', 'named-public', true);
    await waitFor(() => expect(hook.result.current.pending).toBe(false));
    expect(hook.result.current.state?.executionPolicy).toBe('trusted');
    hook.rerender({ mode: 'strict', id: 'named-public', running: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(setPermissionMode).not.toHaveBeenCalled();
    expect(hook.result.current.state?.executionPolicy).toBe('trusted');
  });

  it('loads each existing session independently when switching away from a draft', async () => {
    getPermissionMode.mockImplementation(async ({ sessionId }) => ({
      currentModeId: sessionId === 'first' ? 'dont_ask' : 'default',
      executionPolicy: sessionId === 'first' ? 'full-auto' : 'strict',
      availableModes: modes,
    }));
    const hook = mount('standard', 'first');
    await waitFor(() => expect(hook.result.current.state?.executionPolicy).toBe('full-auto'));
    hook.rerender({ mode: 'standard', id: null });
    await act(async () => {
      await hook.result.current.setMode('accept_edits', 'balanced');
    });
    hook.rerender({ mode: 'free', id: 'second' });
    await waitFor(() => expect(hook.result.current.state?.executionPolicy).toBe('strict'));
    hook.rerender({ mode: 'free', id: 'first' });
    await waitFor(() => expect(hook.result.current.state?.executionPolicy).toBe('full-auto'));
    expect(setPermissionMode).not.toHaveBeenCalled();
  });

  it('inherits the default into a new draft while preserving an explicit draft choice', async () => {
    const hook = mount('strict', null);
    expect(hook.result.current.state?.executionPolicy).toBe('strict');
    await act(async () => {
      await hook.result.current.setMode('dont_ask', 'trusted');
    });
    hook.rerender({ mode: 'standard', id: null });
    expect(hook.result.current.state?.executionPolicy).toBe('trusted');
    expect(setPermissionMode).not.toHaveBeenCalled();
  });

  it('keeps session overrides when changing the default and permits an explicit new choice', async () => {
    const hook = mount();
    await waitFor(() => expect(hook.result.current.pending).toBe(false));
    await act(async () => {
      await hook.result.current.setMode('default', 'strict');
    });
    setPermissionMode.mockClear();
    hook.rerender({ mode: 'standard', id: 'named-public' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(setPermissionMode).not.toHaveBeenCalled();
    expect(hook.result.current.state?.executionPolicy).toBe('strict');
    await act(async () => {
      await hook.result.current.setMode('dont_ask', 'full-auto');
    });
    expect(setPermissionMode).toHaveBeenCalledWith({
      sessionId: 'named-public',
      modeId: 'dont_ask',
      executionPolicy: 'full-auto',
    });
  });

  it('does not promote a legacy Full Auto default into a new draft', () => {
    const hook = mount('full-auto', null);
    expect(hook.result.current.state?.executionPolicy).toBe('trusted');
    expect(setPermissionMode).not.toHaveBeenCalled();
  });

  it('releases an abandoned draft override before inheriting defaults into the next draft', async () => {
    const hook = mount('strict', null);
    await act(async () => {
      await hook.result.current.setMode('dont_ask', 'trusted');
    });
    hook.rerender({ mode: 'strict', id: null, draftId: 'replacement' });
    expect(hook.result.current.state?.executionPolicy).toBe('strict');
    hook.rerender({ mode: 'standard', id: null, draftId: 'replacement' });
    expect(hook.result.current.state?.executionPolicy).toBe('balanced');
  });

  it('sends the four-tier field and reads it back without rewriting the named profile config', async () => {
    const request = vi.fn(async () => ({
      current_mode_id: 'dont_ask',
      execution_policy: 'full-auto',
      available_modes: modes,
    }));
    const service = createOriaCoreTurnControlService({
      supervisor: { request } as never,
      requireOwner: vi.fn(),
      hasOwner: () => true,
      liveSessionId: () => 'native-session',
      liveSessionProfileParams: () => ({ profile: 'work' }),
      ownedDurableSessionTarget: vi.fn(),
    });
    const result = await service.setPermissionMode(7, {
      sessionId: 'named-public',
      modeId: 'dont_ask',
      executionPolicy: 'full-auto',
    });
    expect(request).toHaveBeenCalledWith('session.mode.set', {
      session_id: 'native-session',
      profile: 'work',
      mode_id: 'dont_ask',
      execution_policy: 'full-auto',
    });
    expect(result.executionPolicy).toBe('full-auto');
  });
});
