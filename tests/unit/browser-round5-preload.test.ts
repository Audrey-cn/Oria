import { EventEmitter } from 'node:events';
import type { IpcRenderer } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserViewApi } from '../../electron/preload-api/browser-view';
import { createBrowserApi } from '../../electron/preload-api/browser';

function bridge() {
  const emitter = new EventEmitter();
  const ipc = Object.assign(emitter, { invoke: vi.fn().mockResolvedValue({ ok: true }) });
  return { emitter, ipc: ipc as unknown as IpcRenderer, invoke: ipc.invoke };
}

describe('Round 5 browser preload contract', () => {
  it('passes all native browser commands through registered scoped IPC channels', async () => {
    const { ipc, invoke } = bridge();
    const api = createBrowserViewApi(ipc);
    const scope = { scopeId: 'session:tab' };
    await api.stop(scope);
    expect(invoke).toHaveBeenLastCalledWith('browser-view:stop', scope);
    await api.openDevTools(scope);
    expect(invoke).toHaveBeenLastCalledWith('browser-view:open-devtools', scope);
    const find = { ...scope, text: 'needle', options: { forward: false, findNext: true } };
    await api.findInPage(find);
    expect(invoke).toHaveBeenLastCalledWith('browser-view:find-in-page', find);
    const download = { ...scope, downloadId: 'tracked', action: 'show-in-folder' as const };
    await api.downloadAction(download);
    expect(invoke).toHaveBeenLastCalledWith('browser-view:download-action', download);
    const geometry = {
      ...scope,
      bounds: { x: 500, y: 100, width: 400, height: 500 },
      viewport: { width: 1280, height: 900, offsetX: -120, offsetY: -30 },
    };
    await api.setBounds(geometry);
    expect(invoke).toHaveBeenLastCalledWith('browser-view:set-bounds', geometry);
  });

  it('passes the Playwright auto-download preference through the preload', async () => {
    const { ipc, invoke } = bridge();
    const api = createBrowserApi(ipc);
    invoke.mockResolvedValueOnce(true);
    expect(await api.getPlaywrightAutoDownload()).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('browser:get-playwright-auto-download');
    invoke.mockResolvedValueOnce(false);
    expect(await api.setPlaywrightAutoDownload(false)).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('browser:set-playwright-auto-download', false);
  });

  it('passes readiness and control requests without changing their payloads', async () => {
    const { ipc, invoke } = bridge();
    const api = createBrowserApi(ipc);
    await api.checkReadiness();
    expect(invoke).toHaveBeenLastCalledWith('browser:check-readiness');
    await api.takeOver({ scopeId: 'session:tab' });
    expect(invoke).toHaveBeenLastCalledWith('browser:take-over', { scopeId: 'session:tab' });
    await api.handBack({ scopeId: 'session:tab' });
    expect(invoke).toHaveBeenLastCalledWith('browser:hand-back', { scopeId: 'session:tab' });
  });

  it.each([
    ['browser-view:page-meta', 'onPageMeta'],
    ['browser-view:download-updated', 'onDownloadUpdated'],
    ['browser-view:find-requested', 'onFindRequested'],
  ] as const)('removes the exact %s listener on cleanup', (channel, method) => {
    const { ipc, emitter } = bridge();
    const api = createBrowserViewApi(ipc);
    const callback = vi.fn();
    const unsubscribe = api[method](callback);
    const payload = { scopeId: 'session:tab', marker: 'only payload' };
    emitter.emit(channel, { senderId: 7 }, payload);
    expect(callback).toHaveBeenCalledWith(payload);
    unsubscribe();
    expect(emitter.listenerCount(channel)).toBe(0);
    emitter.emit(channel, {}, payload);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('removes the exact agent activity listener on cleanup', () => {
    const { ipc, emitter } = bridge();
    const api = createBrowserApi(ipc);
    const callback = vi.fn();
    const unsubscribe = api.onAgentActivity(callback);
    const payload = { id: 'action-1', controlOwner: 'user', phase: 'control' };
    emitter.emit('browser:agent-activity', {}, payload);
    expect(callback).toHaveBeenCalledWith(payload);
    unsubscribe();
    expect(emitter.listenerCount('browser:agent-activity')).toBe(0);
  });

  it('invokes subagent list, takeover and resume and removes its state subscription', async () => {
    const { ipc, invoke, emitter } = bridge();
    const api = createBrowserApi(ipc);
    const browserSessionId = 'bs-1';
    await api.getSubagentSessions();
    expect(invoke).toHaveBeenLastCalledWith('browser:get-subagent-sessions');
    await api.takeOver({ browserSessionId });
    expect(invoke).toHaveBeenLastCalledWith('browser:take-over', { browserSessionId });
    const request = { browserSessionId, instruction: 'Verification completed' };
    await api.resumeSubagent(request);
    expect(invoke).toHaveBeenLastCalledWith('browser:resume-subagent', request);
    const callback = vi.fn();
    const unsubscribe = api.onSubagentStateChanged(callback);
    const payload = { browserSessionId, status: 'paused_for_user', pauseReason: 'CAPTCHA_BLOCKED' };
    emitter.emit('browser:subagent-state-changed', {}, payload);
    expect(callback).toHaveBeenCalledWith(payload);
    unsubscribe();
    expect(emitter.listenerCount('browser:subagent-state-changed')).toBe(0);
  });
});
