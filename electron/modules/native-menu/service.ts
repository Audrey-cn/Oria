import { Menu, app, shell, BrowserWindow, type MenuItemConstructorOptions } from 'electron';

import { DEFAULT_ZOOM_LEVEL, ZOOM_STEP } from '../zoom';
import { setAndPersistZoomLevel } from '../zoom/ipc';
import { sendClosePreviewRequestedToWindow } from '../preview-chrome';
import { windowRegistryService } from '../window-registry';

function getFocusedWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow();
}

export function buildApplicationMenu(): Menu {
  const isMac = process.platform === 'darwin';

  // Official Hermes parity (F18): one shared item so the mac app submenu and
  // the Win/Linux Help menu both host the same "Check for Updates…" entry.
  // The click pushes a main→renderer request; the renderer opens the updates
  // surface (settings About section).
  const checkForUpdatesItem: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: () => getFocusedWindow()?.webContents.send('menu:open-updates-requested'),
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: `About ${app.name}` },
              checkForUpdatesItem,
              { type: 'separator' as const },
              {
                label: 'Settings...',
                accelerator: 'CmdOrCtrl+,',
                click: () => getFocusedWindow()?.webContents.send('menu:open-settings'),
              },
              { type: 'separator' as const },
              { role: 'hide' as const, label: `Hide ${app.name}` },
              { role: 'hideOthers' as const, label: 'Hide Others' },
              { role: 'unhide' as const, label: 'Show All' },
              { type: 'separator' as const },
              { role: 'quit' as const, label: `Quit ${app.name}`, accelerator: 'CmdOrCtrl+Q' },
            ] satisfies MenuItemConstructorOptions[],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Chat',
          accelerator: 'CmdOrCtrl+N',
          click: () => getFocusedWindow()?.webContents.send('menu:new-chat'),
        },
        {
          // Official Hermes parity: deliberately NO accelerator — ⌘O is a
          // rebindable RENDERER keybind (workspace.openFolder); a menu
          // accelerator would fight the rebind panel and (on macOS) be
          // swallowed before the renderer sees it. Clicking runs the same
          // open-folder-as-project flow through the renderer.
          label: 'Open Folder…',
          click: () => getFocusedWindow()?.webContents.send('menu:open-folder-requested'),
        },
        { type: 'separator' as const },
        {
          // Official Hermes parity: File>Close deliberately has NO ⌘W
          // accelerator — on macOS a registered accelerator is consumed by
          // the OS menu before the web contents ever sees the key, which
          // would bypass the F9 before-input-event intercept and the
          // renderer's tab-vs-window decision. Clicking routes chat windows
          // (main/thread) through the same close request, so an open
          // preview closes first; any other window closes directly.
          label: 'Close Window',
          click: () => {
            const window = getFocusedWindow();
            if (!window || window.isDestroyed()) return;
            const entry = windowRegistryService.getByWebContentsId(window.webContents.id);
            if (entry?.type === 'main' || entry?.type === 'thread') {
              sendClosePreviewRequestedToWindow(window);
              return;
            }
            window.close();
          },
        },
      ] satisfies MenuItemConstructorOptions[],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const, label: 'Undo' },
        { role: 'redo' as const, label: 'Redo' },
        { type: 'separator' as const },
        { role: 'cut' as const, label: 'Cut' },
        { role: 'copy' as const, label: 'Copy' },
        { role: 'paste' as const, label: 'Paste' },
        { role: 'selectAll' as const, label: 'Select All' },
      ] satisfies MenuItemConstructorOptions[],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Sidebar',
          accelerator: 'CmdOrCtrl+B',
          click: () => getFocusedWindow()?.webContents.send('menu:toggle-sidebar'),
        },
        { type: 'separator' as const },
        {
          label: 'Command Palette',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => getFocusedWindow()?.webContents.send('menu:command-palette'),
        },
        { type: 'separator' as const },
        { role: 'reload' as const, label: 'Reload' },
        { role: 'forceReload' as const, label: 'Force Reload' },
        { role: 'toggleDevTools' as const, label: 'Toggle Developer Tools' },
        { type: 'separator' as const },
        // Zoom roles replaced with click handlers through the official
        // persist+notify funnel (F10): raw roles change the level without
        // persisting it or telling the renderer. Labels and accelerators
        // match the role defaults so Cmd/Ctrl +/-/0 keep working.
        {
          label: 'Actual Size',
          accelerator: 'CmdOrCtrl+0',
          click: () => setAndPersistZoomLevel(getFocusedWindow(), DEFAULT_ZOOM_LEVEL),
        },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => {
            const window = getFocusedWindow();
            if (window && !window.isDestroyed()) {
              setAndPersistZoomLevel(window, window.webContents.getZoomLevel() + ZOOM_STEP);
            }
          },
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => {
            const window = getFocusedWindow();
            if (window && !window.isDestroyed()) {
              setAndPersistZoomLevel(window, window.webContents.getZoomLevel() - ZOOM_STEP);
            }
          },
        },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const, label: 'Toggle Full Screen' },
      ] satisfies MenuItemConstructorOptions[],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' as const, label: 'Minimize' },
        { role: 'zoom' as const, label: 'Zoom' },
        ...(isMac
          ? [
              { type: 'separator' as const },
              { role: 'front' as const, label: 'Bring All to Front' },
            ]
          : []),
      ] satisfies MenuItemConstructorOptions[],
    },
    {
      label: 'Help',
      submenu: [
        // Official placement: the Help menu hosts Check for Updates… on
        // Win/Linux (mac shows it in the app submenu instead).
        ...(isMac ? [] : [checkForUpdatesItem]),
        {
          label: 'Documentation',
          click: () => void shell.openExternal('https://github.com/Audrey-cn/Oria'),
        },
        {
          label: 'Report Issue',
          click: () => void shell.openExternal('https://github.com/Audrey-cn/Oria/issues'),
        },
        { type: 'separator' as const },
        { role: 'about' as const, label: `About ${app.name}` },
      ] satisfies MenuItemConstructorOptions[],
    },
  ];

  return Menu.buildFromTemplate(template);
}
