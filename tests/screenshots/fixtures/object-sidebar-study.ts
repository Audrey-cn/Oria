import type {
  BotTaskLedgerListener,
  BotTaskRecord,
} from '../../../electron/modules/bot-task-ledger/types';
import { objectCompanions } from '../../../src/modules/bot-shell/model/objectCompanions';
import { writeBotPanelState } from '../../../src/modules/bot-shell/model/botPanelState';
import './object-sidebar-study.css';

// Fixture-only task receipts drive the same sidebar state as a running Bot task.
export function installSidebarStudy() {
  const ledger = window.electronAPI.botTaskLedger;
  const listeners = new Set<BotTaskLedgerListener>();
  let records: BotTaskRecord[] = [];
  let sequence = 0;
  const createdAt = Date.now();
  ledger.list = async () => records;
  ledger.overview = async () => ({ tasks: records, recoveryBackupPath: null });
  ledger.onChanged = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  writeBotPanelState({ sidebarCollapsed: true, drawerTab: null });

  const controls = document.createElement('div');
  controls.className = 'portrait-study-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '侧栏头像对照');
  controls.innerHTML = `<strong>侧栏辨形</strong>
    <div class="portrait-study-options" role="group" aria-label="动作">
      <button type="button" data-mode="rest">静止</button>
      <button type="button" data-mode="act">循环执行</button>
    </div>
    <div class="portrait-study-options portrait-study-backplates" role="group" aria-label="浅色头像底板">
      <button type="button" data-backplate="clear" aria-pressed="true">无底板</button>
      <button type="button" data-backplate="tinted" aria-pressed="false">6% 灰底</button>
    </div>`;
  document.body.prepend(controls);
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button[data-mode]');
  const backplates = controls.querySelectorAll<HTMLButtonElement>('button[data-backplate]');
  document.documentElement.dataset.portraitBackplate = 'clear';
  for (const button of backplates) {
    button.onclick = () => {
      document.documentElement.dataset.portraitBackplate = button.dataset.backplate;
      for (const option of backplates)
        option.setAttribute('aria-pressed', String(option === button));
    };
  }
  const members = objectCompanions.filter(({ id }) => id !== 'paper-boat' && id !== 'desk-bell');
  function setMode(executing: boolean) {
    const mode = executing ? 'act' : 'rest';
    if (document.documentElement.dataset.portraitStudy === mode) return;
    document.documentElement.dataset.portraitStudy = mode;
    for (const button of buttons)
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    if (!executing && records.length === 0) return;
    const at = Date.now();
    sequence += 1;
    records = members.map(({ id }) => ({
      id: `portrait-study-${id}`,
      botId: id,
      title: '头像动作试用',
      prompt: '',
      status: executing ? 'running' : 'completed',
      tier: 'short',
      backend: 'oriaCore',
      budget: { maxRetries: 0, maxDurationMs: 0, checkpointIntervalMs: 0 },
      eventSeq: sequence,
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 0, output: 0, total: 0 },
      createdAt,
      updatedAt: at,
    }));
    for (const task of records) {
      const event = {
        taskId: task.id,
        seq: sequence,
        at,
        status: task.status,
        type: 'task.transitioned',
      } as const;
      for (const listener of listeners) listener({ task, event });
    }
  }
  for (const button of buttons) button.onclick = () => setMode(button.dataset.mode === 'act');
  setMode(false);
}
