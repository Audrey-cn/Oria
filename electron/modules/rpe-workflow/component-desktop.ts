import path from 'node:path';
import { app, dialog, webContents } from 'electron';
import { ch } from '../../shared/ipc-channels';
import { windowRegistryService } from '../window-registry';
import { RpeComponentManager } from './component-manager';

export function desktopComponents(
  dbPath: string,
  basePython: string,
  activate: (python: string, ledger?: string) => void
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
    async confirm(build, change) {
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
          ...(change === 'resume'
            ? [
                zh
                  ? '旧版设置或账本有变化。是否重新连接上次使用的独立账本？继续将沿用该账本的开关设置，即使你已在旧版关闭 RPE。原账本及其记录单独保留，不合并、不重放。取消将暂停 RPE，重启后可再次选择。'
                  : 'The older settings or ledger changed. Reconnect the separate ledger with its own settings? RPE may be enabled there even if you turned it off in the older version. The original records stay separate. Nothing will be merged or replayed. Cancel pauses RPE until you restart and choose again.',
              ]
            : change === 'upgrade'
              ? [
                  zh
                    ? '将从当前账本复制升级，单独保存新版记录。请先完成或取消旧任务，需要继续时重新提交并确认。原账本会保留。'
                    : 'The new version will work on a copy of the active ledger. Finish or cancel old tasks, then resubmit and review as needed. The original ledger is retained.',
                ]
              : change === 'restore'
                ? [
                    zh
                      ? '将重新打开该版本对应的账本。新版记录会独立保留，不会合并。已生成的文件仍在，请先核对，避免重复执行。'
                      : 'The ledger for that version will reopen. Newer records stay separate. Check delivered files before repeating any work.',
                  ]
                : []),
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
