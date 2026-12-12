import { desktopCapturer, type Display } from 'electron';
import {
  getMacOSPermissionStatus,
  MACOS_PRIVACY_URLS,
  requestMacOSPermission,
} from '../../app/macos-permissions';
import {
  COMPANION_IMAGE_DATA_URL_LIMIT,
  COMPANION_IMAGE_TITLE_LIMIT,
  type CompanionScreenRequest,
  type CompanionScreenSource,
} from '../../shared/companion';
import type { CompanionScreenLookupResult } from './types';

const ORIA_SOURCE_NAMES = new Set(['oria', 'oria dev', 'oria quick']);
let firstScreenPermissionRequest: ReturnType<typeof requestMacOSPermission> | undefined;

export async function captureCompanionScreenLookup(
  platform = process.platform,
  isForeground?: () => boolean,
  request: CompanionScreenRequest = {},
  displays: Pick<Display, 'id' | 'label'>[] = []
): Promise<CompanionScreenLookupResult> {
  try {
    if (platform === 'darwin') {
      let status = getMacOSPermissionStatus('screen-capture');
      if (status !== 'granted' && isForeground) {
        // Only the visible, focused Companion flow can initiate the permission prompt.
        if (!isForeground()) return { ok: false, error: 'capture-failed' };
        firstScreenPermissionRequest ??= requestMacOSPermission('screen-capture');
        await firstScreenPermissionRequest;
        status = getMacOSPermissionStatus('screen-capture');
      }
      if (status !== 'granted') {
        return {
          ok: false,
          needsPermission: true,
          privacyUrl: MACOS_PRIVACY_URLS['screen-capture'],
        };
      }
    }

    let activeId: number | undefined;
    const ownWindowIds = new Set<string>();
    try {
      // The panel may already have focus. Look for the foremost external window.
      const { openWindows } = await import('get-windows');
      const windows = await openWindows(
        platform === 'darwin'
          ? { accessibilityPermission: false, screenRecordingPermission: true }
          : undefined
      );
      const ordered = platform === 'linux' ? [...windows].reverse() : windows;
      activeId = ordered.find((window) => window.owner.processId !== process.pid)?.id;
      for (const window of windows) {
        if (window.owner.processId === process.pid) ownWindowIds.add(String(window.id));
      }
    } catch {
      // Native enumeration is optional. Electron can still provide capture sources.
    }
    if (isForeground && !isForeground()) return { ok: false, error: 'capture-failed' };

    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 1280, height: 800 },
    });
    if (isForeground && !isForeground()) return { ok: false, error: 'capture-failed' };
    const available = sources.filter((source) => {
      if (source.thumbnail.isEmpty()) return false;
      const [kind, id] = source.id.split(':');
      const name = source.name.trim().toLowerCase();
      return (
        kind === 'screen' ||
        (kind === 'window' && !ownWindowIds.has(id) && !!name && !ORIA_SOURCE_NAMES.has(name))
      );
    });
    const options: CompanionScreenSource[] = available.map((item) => {
      if (item.id.startsWith('window:')) {
        return { id: item.id, title: item.name.slice(0, COMPANION_IMAGE_TITLE_LIMIT) };
      }
      const displayId = item.display_id || item.id.split(':')[1];
      const label = request.english ? 'Entire screen · Display' : '整屏 · 显示器';
      const display = displays.findIndex((entry) => String(entry.id) === item.display_id);
      const nativeName = item.name.trim();
      const number = nativeName.match(/^(?:screen|display|屏幕|显示器)\s*(\d+)$/i)?.[1];
      const fallback =
        !item.display_id && /^\d+$/.test(displayId) ? Number(displayId) + 1 : displayId;
      const ordinal = number ?? (display >= 0 ? display + 1 : fallback);
      const name =
        displays[display]?.label ||
        (number || /^(?:entire screen|display|screen)$/i.test(nativeName) ? '' : nativeName);
      const title = `${label} ${ordinal}${name ? ' · ' + name : ''}`;
      return { id: item.id, displayId, title: title.slice(0, COMPANION_IMAGE_TITLE_LIMIT) };
    });
    // A vanished window or a remapped display must never select the next capture.
    const selected = request.source;
    const index = options.findIndex((option) =>
      selected
        ? option.id === selected.id &&
          option.displayId === selected.displayId &&
          option.title === selected.title
        : !request.choose && activeId !== undefined && option.id.startsWith(`window:${activeId}:`)
    );
    if (index < 0) {
      return options.length
        ? { ok: false, sources: options, ...(selected ? { unavailable: true } : {}) }
        : { ok: false, error: 'no-active-window' };
    }
    const source = available[index];
    let dataUrl = source.thumbnail.toDataURL();
    if (dataUrl.length > COMPANION_IMAGE_DATA_URL_LIMIT) {
      dataUrl = `data:image/jpeg;base64,${source.thumbnail.toJPEG(85).toString('base64')}`;
      if (dataUrl.length > COMPANION_IMAGE_DATA_URL_LIMIT) {
        return { ok: false, error: 'capture-failed' };
      }
    }
    return {
      ok: true,
      sourceId: source.id,
      title: options[index].title,
      dataUrl,
    };
  } catch {
    return { ok: false, error: 'capture-failed' };
  }
}
