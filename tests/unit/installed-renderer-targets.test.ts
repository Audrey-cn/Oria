// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { rendererTargets } from '../electron/renderer-targets';

const endpoint = new URL('ws://127.0.0.1:12345/devtools/browser/test');
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps probing the same live process after a slow DevTools sample', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
  const targets = [{ type: 'page', url: 'file:///index.html' }];
  const probe = vi
    .fn()
    .mockImplementationOnce(async () => {
      controller.abort(new DOMException('slow response', 'TimeoutError'));
      throw controller.signal.reason;
    })
    .mockResolvedValueOnce(Response.json(targets));
  vi.stubGlobal('fetch', probe);
  expect(await rendererTargets(endpoint, () => true)).toEqual([]);
  expect(timeout).toHaveBeenCalledWith(2000);
  expect(await rendererTargets(endpoint, () => true)).toEqual(targets);
  expect(probe.mock.calls.map(([url]) => url)).toEqual(
    Array(2).fill('http://127.0.0.1:12345/json/list')
  );
});

it('does not mask an exited app, invalid target list, network error or HTTP failure', async () => {
  const probe = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}))
    .mockRejectedValueOnce(new Error('network failure'))
    .mockResolvedValueOnce(new Response('', { status: 503 }));
  vi.stubGlobal('fetch', probe);
  await expect(rendererTargets(endpoint, () => false)).rejects.toThrow('exited');
  expect(probe).not.toHaveBeenCalled();
  await expect(rendererTargets(endpoint, () => true)).rejects.toThrow('Invalid');
  await expect(rendererTargets(endpoint, () => true)).rejects.toThrow('network failure');
  await expect(rendererTargets(endpoint, () => true)).rejects.toThrow('503');
});
