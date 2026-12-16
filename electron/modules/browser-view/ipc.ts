import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { validateExternalNavigationUrl } from '../../shared/url-safety';
import { parseBrowserAssistanceAction } from '../../shared/browser-assistance';
import { browserViewService } from './service';

const scopeId = z.string().min(1).max(256);
const urlRequest = z.object({ scopeId, url: z.string().min(1).max(16_384) }).strict();
const scopeRequest = z.object({ scopeId }).strict();
const elementPickerRequest = z
  .object({ scopeId, language: z.enum(['zh', 'en']).optional() })
  .strict();
const clearSiteDataRequest = z
  .object({ scopeId: scopeId.optional(), origin: z.string().min(1).max(16_384).optional() })
  .strict();
// DOM geometry retains fractional CSS pixels until the service converts to DIP.
const geometry = z.number().finite().min(0).max(1_000_000);
const boundsRequest = z
  .object({
    scopeId,
    bounds: z
      .object({ x: geometry, y: geometry, width: geometry, height: geometry })
      .strict()
      .nullable(),
    viewport: z
      .object({
        width: geometry.positive(),
        height: geometry.positive(),
        offsetX: z.number().finite().min(-1_000_000).max(0),
        offsetY: z.number().finite().min(-1_000_000).max(0),
      })
      .strict()
      .optional(),
  })
  .strict();
const assistanceTarget = z
  .object({
    scopeId,
    sessionId: z.string().min(1).max(256),
    requestId: z.string().min(1).max(256),
  })
  .strict();
const assistanceRequest = assistanceTarget
  .extend({
    expectedUrl: z.string().min(1).max(16_384),
    operation: z.unknown(),
  })
  .strict();
const readRequest = z
  .object({
    scopeId,
    manualCopy: z.literal(true).optional(),
    start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    count: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();
const interactiveRequest = z.object({ scopeId, interactive: z.boolean() }).strict();
const point = z.number().min(0).max(1_000_000);
const hitTestRequest = z.object({ scopeId, x: point, y: point }).strict();
const findRequest = z
  .object({
    scopeId,
    text: z.string().max(16_384),
    options: z
      .object({
        forward: z.boolean().optional(),
        findNext: z.boolean().optional(),
        matchCase: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const downloadActionRequest = z
  .object({
    scopeId,
    downloadId: z.string().min(1).max(256),
    action: z.enum(['pause', 'resume', 'cancel', 'open', 'show-in-folder']),
  })
  .strict();

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('Invalid browser view request.');
  return result.data;
}

function failure(error: unknown) {
  return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
}

async function navigationCommand(
  event: IpcMainInvokeEvent,
  input: unknown,
  command: 'goBack' | 'goForward' | 'reload'
) {
  try {
    const request = parse(scopeRequest, input);
    await browserViewService[command](event.sender, request.scopeId);
    const state = browserViewService.getNavigationState(event.sender, request.scopeId);
    if (!state) return { ok: false, error: 'Browser view not found.' };
    return { ok: true, state };
  } catch (error) {
    return failure(error);
  }
}

export function registerBrowserViewIpc(): void {
  ipcMain.handle('browser-view:start-element-picker', async (event, input: unknown) => {
    try {
      const request = parse(elementPickerRequest, input);
      return await browserViewService.startElementPicker(
        event.sender,
        request.scopeId,
        request.language
      );
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:stop-element-picker', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      return await browserViewService.stopElementPicker(event.sender, request.scopeId);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:open', async (event, input: unknown) => {
    try {
      const request = parse(urlRequest, input);
      const parent = BrowserWindow.fromWebContents(event.sender);
      if (!parent) return { ok: false, error: 'No parent window available.' };
      const validation =
        request.url === 'about:blank'
          ? { ok: true as const, url: 'about:blank' }
          : validateExternalNavigationUrl(request.url, { allowLocalHttp: true });
      if (!validation.ok) return { ok: false, error: validation.error };
      await browserViewService.open(event.sender, parent, request.scopeId, validation.url);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:close', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      browserViewService.close(event.sender, request.scopeId);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:navigate', async (event, input: unknown) => {
    try {
      const request = parse(urlRequest, input);
      const validation = validateExternalNavigationUrl(request.url, { allowLocalHttp: true });
      if (!validation.ok) return { ok: false, error: validation.error };
      await browserViewService.navigate(event.sender, request.scopeId, validation.url);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:go-back', (event, input: unknown) =>
    navigationCommand(event, input, 'goBack')
  );
  ipcMain.handle('browser-view:go-forward', (event, input: unknown) =>
    navigationCommand(event, input, 'goForward')
  );
  ipcMain.handle('browser-view:reload', (event, input: unknown) =>
    navigationCommand(event, input, 'reload')
  );
  ipcMain.handle('browser-view:clear-site-data', async (event, input: unknown) => {
    try {
      const request = parse(clearSiteDataRequest, input);
      return await browserViewService.clearSiteData(event.sender, request.scopeId, request.origin);
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:capture-frame', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      const image = await browserViewService.captureScreenshot(event.sender, request.scopeId);
      const jpeg = image.toJPEG(85);
      return {
        ok: true,
        imageDataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:stop', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      browserViewService.stop(event.sender, request.scopeId);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:open-devtools', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      browserViewService.openDevTools(event.sender, request.scopeId);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:toggle-devtools', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      const opened = browserViewService.toggleDevTools(event.sender, request.scopeId);
      return { ok: true, opened };
    } catch {
      return { ok: false, opened: false };
    }
  });
  ipcMain.handle('browser-view:find-in-page', async (event, input: unknown) => {
    try {
      const request = parse(findRequest, input);
      browserViewService.findInPage(event.sender, request.scopeId, request.text, request.options);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:download-action', async (event, input: unknown) => {
    try {
      const request = parse(downloadActionRequest, input);
      await browserViewService.downloadAction(
        event.sender,
        request.scopeId,
        request.downloadId,
        request.action
      );
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:list-downloads', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      return {
        ok: true,
        downloads: browserViewService.listDownloads(event.sender, request.scopeId),
      };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle('browser-view:get-navigation-state', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      const state = browserViewService.getNavigationState(event.sender, request.scopeId);
      if (!state) return { ok: false, error: 'Browser view not found.' };
      return { ok: true, state };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:get-url', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      return { ok: true, url: browserViewService.getUrl(event.sender, request.scopeId) };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:set-bounds', async (event, input: unknown) => {
    try {
      const request = parse(boundsRequest, input);
      if (request.viewport)
        browserViewService.setBounds(
          event.sender,
          request.scopeId,
          request.bounds,
          request.viewport
        );
      else browserViewService.setBounds(event.sender, request.scopeId, request.bounds);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:assist', async (event, input: unknown) => {
    try {
      const request = parse(assistanceRequest, input);
      const operation = parseBrowserAssistanceAction(request.operation);
      if (!operation) return { ok: false };
      const value = await browserViewService.assist(event.sender, { ...request, operation });
      return { ok: true, value };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('browser-view:cancel-assist', (event, input: unknown) => {
    try {
      browserViewService.cancelAssist(event.sender, parse(assistanceTarget, input));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('browser-view:read', async (event, input: unknown) => {
    try {
      const request = parse(readRequest, input);
      const value = await browserViewService.read(event.sender, request.scopeId, {
        ...(request.manualCopy ? { manualCopy: true } : {}),
        ...(request.start !== undefined ? { start: request.start } : {}),
        ...(request.count !== undefined ? { count: request.count } : {}),
      });
      return { ok: true, value: value ?? undefined };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser:get-audio-muted', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      const audioMuted = browserViewService.getAudioMuted(event.sender, request.scopeId);
      return audioMuted === null
        ? { ok: false, error: 'Browser view not found.' }
        : { ok: true, audioMuted };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser:set-audio-muted', async (event, input: unknown) => {
    try {
      const request = parse(z.object({ scopeId, muted: z.boolean() }).strict(), input);
      const ok = browserViewService.setAudioMuted(event.sender, request.scopeId, request.muted);
      return ok
        ? { ok: true, audioMuted: request.muted }
        : { ok: false, error: 'Browser view not found.' };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:set-zoom', async (event, input: unknown) => {
    try {
      const request = parse(z.object({ scopeId, zoomFactor: z.number().finite() }).strict(), input);
      const ok = browserViewService.setZoom(event.sender, request.scopeId, request.zoomFactor);
      return ok ? { ok: true } : { ok: false, error: 'Browser view not found.' };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:get-zoom', async (event, input: unknown) => {
    try {
      const request = parse(scopeRequest, input);
      const zoomFactor = browserViewService.getZoom(event.sender, request.scopeId);
      return { ok: true, zoomFactor };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:set-interactive', async (event, input: unknown) => {
    try {
      const request = parse(interactiveRequest, input);
      const ok = browserViewService.setInteractive(
        event.sender,
        request.scopeId,
        request.interactive
      );
      return ok
        ? { ok: true }
        : {
            ok: false,
            error: 'Native browser mouse passthrough is unavailable or the view was closed.',
          };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('browser-view:hit-test', async (event, input: unknown) => {
    try {
      const request = parse(hitTestRequest, input);
      const hit = await browserViewService.hitTest(event.sender, request.scopeId, {
        x: request.x,
        y: request.y,
      });
      return { ok: true, hit };
    } catch (error) {
      return failure(error);
    }
  });
}
