import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { useSkillsData } from '../../src/widgets/codex-shell/ui/plugins/useSkillsData';

afterEach(() => {
  useConfirmStore.getState().resolveConfirm(false);
  cleanup();
  vi.restoreAllMocks();
});

describe('skill removal confirmation', () => {
  it.each([
    ['en', 'Delete skill "weather"?', 'Delete', 'Cancel', true],
    ['zh', '确定要删除技能“weather”吗？', '删除', '取消', false],
  ] as const)(
    'waits for the app dialog in %s before removing a skill',
    async (language, message, confirmLabel, cancelLabel, accepted) => {
      const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const uninstall = vi.fn(async () => undefined);
      const list = vi.fn(async () => [{ id: 'weather', name: 'weather', enabled: true, tags: [] }]);
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        value: { skill: { list, uninstall } },
      });
      const { result } = renderHook(() => useSkillsData({ pluginSkillItems: [], language }));
      await waitFor(() => expect(result.current.skills).toHaveLength(1));
      let removal!: Promise<void>;
      act(() => {
        removal = result.current.handleUninstallSkill('weather', 'weather');
      });
      expect(useConfirmStore.getState().state).toMatchObject({
        message,
        confirmLabel,
        cancelLabel,
        danger: false,
      });
      expect(uninstall).not.toHaveBeenCalled();
      expect(nativeConfirm).not.toHaveBeenCalled();
      await act(async () => {
        useConfirmStore.getState().resolveConfirm(accepted);
        await removal;
      });
      if (accepted) expect(uninstall).toHaveBeenCalledWith('weather');
      else expect(uninstall).not.toHaveBeenCalled();
    }
  );
});
