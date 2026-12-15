import type { BrowserWindow, View, WebContents, WebContentsView } from 'electron';
import type { BuiltinBrowserTarget } from './builtin-page';

/** Capture a single registered renderer for external-tier action telemetry. */
export async function resolveFocusedBrowserOwner(): Promise<WebContents | null> {
  try {
    const [{ default: electron }, { windowRegistryService }] = await Promise.all([
      import('electron'),
      import('../window-registry'),
    ]);
    const parent = electron.BrowserWindow.getFocusedWindow();
    if (
      !parent ||
      parent.isDestroyed() ||
      parent.webContents.isDestroyed() ||
      !windowRegistryService.getByWebContentsId(parent.webContents.id)
    )
      return null;
    return parent.webContents;
  } catch {
    return null;
  }
}

/** Select only one visible child of the focused registered app window. */
export async function resolveFocusedBuiltinBrowserTarget(): Promise<BuiltinBrowserTarget | null> {
  const [{ default: electron }, { windowRegistryService }] = await Promise.all([
    import('electron'),
    import('../window-registry'),
  ]);
  const parent = electron.BrowserWindow.getFocusedWindow();
  if (
    !parent ||
    parent.isDestroyed() ||
    parent.webContents.isDestroyed() ||
    !windowRegistryService.getByWebContentsId(parent.webContents.id)
  )
    return null;
  const candidates = () => visibleBrowserViews(parent);
  const matches = candidates();
  if (matches.length !== 1) return null;
  const view = matches[0];
  const contents = view.webContents;
  const isCurrent = () => {
    if (
      electron.BrowserWindow.getFocusedWindow() !== parent ||
      parent.isDestroyed() ||
      parent.webContents.isDestroyed() ||
      contents.isDestroyed() ||
      !windowRegistryService.getByWebContentsId(parent.webContents.id)
    )
      return false;
    const visible = candidates();
    return visible.length === 1 && visible[0] === view;
  };
  return {
    webContents: contents,
    tabId: String(contents.id),
    owner: parent.webContents,
    isCurrent,
    setVisible: (visible) => {
      const contains = (root: View): boolean => root === view || root.children.some(contains);
      if (
        parent.isDestroyed() ||
        parent.webContents.isDestroyed() ||
        contents.isDestroyed() ||
        !windowRegistryService.getByWebContentsId(parent.webContents.id) ||
        !parent.contentView.children.some(contains)
      )
        throw new Error('Built-in browser view ownership changed.');
      view.setVisible(visible);
    },
  };
}

function safeBrowserContents(contents: WebContents, owner: WebContents): boolean {
  if (
    contents === owner ||
    contents.isDestroyed() ||
    !/^(https?:\/\/|about:blank$)/i.test(contents.getURL())
  )
    return false;
  // WebContentsView's ordinary constructor creates type 'window' in Electron 44;
  // older BrowserView-created contents report 'browserView'. Tree membership and
  // exclusion of the parent's renderer establish ownership for both native types.
  return ['window', 'browserView'].includes(contents.getType());
}

function visibleBrowserViews(parent: BrowserWindow): WebContentsView[] {
  const matches: WebContentsView[] = [];
  const visit = (view: View, ancestorVisible: boolean) => {
    const bounds = view.getBounds();
    const visible = ancestorVisible && view.getVisible() && bounds.width > 0 && bounds.height > 0;
    if (!visible) return;
    const contents = (view as Partial<WebContentsView>).webContents;
    if (contents && safeBrowserContents(contents, parent.webContents))
      matches.push(view as WebContentsView);
    for (const child of view.children) visit(child, visible);
  };
  for (const view of parent.contentView.children) visit(view, true);
  return matches;
}

/** Why resolveFocusedBuiltinBrowserTarget() would return null right now (telemetry/UI only). */
export async function explainBuiltinTargetUnavailable(): Promise<string> {
  try {
    const [{ default: electron }, { windowRegistryService }] = await Promise.all([
      import('electron'),
      import('../window-registry'),
    ]);
    const parent = electron.BrowserWindow.getFocusedWindow();
    if (!parent || parent.isDestroyed() || parent.webContents.isDestroyed())
      return 'no focused Oria window (app in background)';
    if (!windowRegistryService.getByWebContentsId(parent.webContents.id))
      return 'focused window is not a registered Oria window';
    const count = visibleBrowserViews(parent).length;
    return count === 0
      ? 'focused window has no visible browser view'
      : `focused window has ${count} visible browser views (exactly one required)`;
  } catch {
    return 'built-in browser target could not be inspected';
  }
}
