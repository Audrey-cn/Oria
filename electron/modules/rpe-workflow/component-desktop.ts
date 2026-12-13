import path from 'node:path';
import { app, dialog, webContents } from 'electron';
import { ch } from '../../shared/ipc-channels';
import { windowRegistryService } from '../window-registry';
import { RpeComponentManager } from './component-manager';

export function desktopComponents(
  dbPath: string,
  basePython: string,
  activate: (python: string) => void
) {
  return new RpeComponentManager({
    dbPath,
    basePython,
    activate,
    development: !app.isPackaged,
    changed(state) {
      for (const win of windowRegistryService.getAll()) {
        if (win.type !== 'main') continue;
        const sender = webContents.fromId(win.webContentsId);
        try {
          if (sender && !sender.isDestroyed())
            sender.send(ch('rpe-workflow:component-changed'), state);
        } catch {
          // Closing a window during download must not invalidate a verified transaction.
        }
      }
    },
    async chooseFile() {
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Oria RPE', extensions: ['oria-rpe'] }],
      });
      const selected = result.filePaths[0];
      return !result.canceled && selected && path.extname(selected) === '.oria-rpe'
        ? selected
        : null;
    },
    async confirm(build) {
      const zh = app.getLocale().startsWith('zh');
      const source = build.track === 'bundled' ? (zh ? '内置' : 'Bundled') : build.track;
      const result = await dialog.showMessageBox({
        type: build.track === 'preview' ? 'warning' : 'question',
        title: 'Oria · RPE',
        message: zh
          ? `切换至 RPE ${build.version}（${source}）？`
          : `Switch to RPE ${build.version} (${source})?`,
        detail: [
          zh
            ? '仅重启 RPE。请先处理待确认的提案并等待任务完成。'
            : 'Only RPE will restart. Resolve pending proposals and finish tasks first.',
          build.revision,
          'SHA-256 ' + build.sha256,
        ].join('\n'),
        buttons: zh ? ['取消', '确认切换'] : ['Cancel', 'Switch version'],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
  });
}
