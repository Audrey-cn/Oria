import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';

export interface ComputerIndicatorEntry {
  id: string;
  botName: string;
  actionLabel: string;
}

export interface ComputerIndicatorDeps {
  createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  getPrimaryWorkArea: () => { x: number; y: number; width: number; height: number };
  onStop?: (id: string) => void;
  onStopAll?: () => void;
}

export interface ComputerIndicatorHandle {
  update: (entries: readonly ComputerIndicatorEntry[]) => void;
  hide: () => void;
  destroy: () => void;
  isVisible: () => boolean;
}

export function escapeIndicatorHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderComputerIndicatorHtml(
  entries: readonly ComputerIndicatorEntry[],
  labels: { title?: string; stop?: string; stopAll?: string } = {}
): string {
  const title = escapeIndicatorHtml(labels.title ?? 'Oria is controlling your screen');
  const stopAll = escapeIndicatorHtml(labels.stopAll ?? 'Stop all');
  const rows = entries
    .slice(0, 4)
    .map(
      (entry) =>
        `<div class="row"><span class="dot"></span><span class="name">${escapeIndicatorHtml(entry.botName)}</span><span class="act">${escapeIndicatorHtml(entry.actionLabel)}</span></div>`
    )
    .join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; padding: 8px 12px; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    background: rgba(11, 14, 20, 0.92); color: #f8fafc; border: 0.5px solid rgba(94, 234, 212, 0.35);
    border-radius: 14px; font-size: 12px; user-select: none; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
  .title { font-weight: 600; color: #5eead4; }
  .stop { border: 0.5px solid rgba(248, 113, 113, 0.45); background: rgba(239, 68, 68, 0.16);
    color: #fecaca; border-radius: 999px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  .row { display: flex; align-items: center; gap: 6px; padding: 2px 0; color: rgba(241, 245, 249, 0.88); }
  .dot { width: 6px; height: 6px; border-radius: 999px; background: #2dd4bf; flex: none; }
  .name { font-weight: 500; }
  .act { opacity: 0.68; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
</head>
<body>
  <div class="head">
    <span class="title">${title}</span>
    <button class="stop" type="button">${stopAll}</button>
  </div>
  ${rows}
</body>
</html>`;
}

/**
 * DS Bot-grade OS-level non-focus-stealing floating indicator (`showInactive`)
 * shown whenever Oria is actively automating the user's screen/computer.
 */
export function createComputerIndicator(deps: ComputerIndicatorDeps): ComputerIndicatorHandle {
  let win: BrowserWindow | null = null;
  let visible = false;

  const ensureWindow = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win;
    const area = deps.getPrimaryWorkArea();
    const width = 300;
    const height = 84;
    win = deps.createWindow({
      width,
      height,
      x: Math.round(area.x + area.width - width - 16),
      y: Math.round(area.y + 16),
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hasShadow: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    return win;
  };

  return {
    update(entries) {
      if (!entries.length) {
        this.hide();
        return;
      }
      const target = ensureWindow();
      const html = renderComputerIndicatorHtml(entries);
      void target.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      if (!visible) {
        if (typeof target.showInactive === 'function') target.showInactive();
        else target.show();
        visible = true;
      }
    },
    hide() {
      if (win && !win.isDestroyed() && visible) {
        win.hide();
      }
      visible = false;
    },
    destroy() {
      visible = false;
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
      win = null;
    },
    isVisible() {
      return visible;
    },
  };
}
