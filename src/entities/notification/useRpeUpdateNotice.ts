import { useEffect } from 'react';
import type { RpeComponentState } from '@electron/shared/rpe-workflow';
import { notificationService } from './service';

export function useRpeUpdateNotice(zh: boolean) {
  useEffect(() => {
    const api = window.electronAPI?.rpeWorkflow;
    if (!api?.component) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const display = (state: RpeComponentState) => {
      const build = state.available[0];
      if (!alive || state.phase !== 'idle' || !state.notice || state.problem || !build) return;
      const key = 'oria-rpe-update-seen';
      try {
        if (localStorage.getItem(key) === build.sha256) return;
        localStorage.setItem(key, build.sha256);
      } catch {
        return;
      }
      notificationService.add({
        title: zh ? `RPE ${build.version} 可更新` : `RPE ${build.version} is available`,
        message: zh
          ? '打开连接器中的 RPE-Harness 查看更新说明，确认后再安装。'
          : 'Open RPE-Harness in Connectors to review the changes and choose when to install.',
        type: 'info',
        showSystemNotification: false,
      });
    };
    const off = api.onComponentChanged?.(display);
    const poll = async () => {
      try {
        const state = await api.component!({ type: 'daily' });
        if (!alive || state.problem === 'development') return;
        display(state);
      } catch {
        // Only registered main windows have access. Retry if startup has not finished.
      }
      if (alive) timer = setTimeout(() => void poll(), 3_600_000);
    };
    timer = setTimeout(() => void poll(), 12000);
    return () => {
      alive = false;
      clearTimeout(timer);
      off?.();
    };
  }, [zh]);
}
