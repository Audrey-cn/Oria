import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotProfileSettingsPanel } from '../../src/modules/bot-shell/components/BotProfileSettingsPanel';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  getBotPermissionPolicy,
  grantBotFullAccessLease,
  setBotBasePermissionPosture,
} from '../../src/modules/bot-shell/model/botPermissionPolicy';
import { writeBotBackendConfig } from '../../src/shared/lib/botBackendStorage';

const botKey = 'profile:l13';
const storageKey = 'oria:bot-permission-policy:v1';

function controller() {
  return {
    selectedBot: {
      id: botKey,
      kind: 'direct',
      displayName: 'L13',
      profile: 'l13',
      subtitle: '',
      updatedAt: null,
      running: false,
      linkedSessionCount: 0,
      linkedRoutineCount: 0,
    },
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    updateBotAppearance: vi.fn(),
    setBotModel: vi.fn(),
  } as unknown as BotShellController;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Wave L13 simplified Bot permissions', () => {
  it.each(['oriaCore', 'codex-cli', 'claude-code'] as const)(
    'offers only two permission modes for %s',
    (engine) => {
      writeBotBackendConfig('l13', { engine });
      render(<BotProfileSettingsPanel language="zh" controller={controller()} />);
      fireEvent.click(screen.getByRole('button', { name: '权限级别' }));
      const permissions = within(screen.getByRole('dialog', { name: '权限级别' }));
      expect(permissions.getAllByRole('radio')).toHaveLength(2);
      expect(permissions.getByRole('radio', { name: '自治巡航（默认）' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(permissions.getByRole('radio', { name: '逐步审批' })).toHaveAttribute(
        'aria-checked',
        'false'
      );
      for (const text of ['临时全权授权', '15 分钟', '1 小时', '4 小时', '本次任务'])
        expect(screen.queryByText(text)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '权限级别' })).toHaveTextContent(
        '自治巡航（默认）'
      );
    }
  );

  it('shows the English two-tier selector with autonomous selected by default', () => {
    render(<BotProfileSettingsPanel language="en" controller={controller()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }));
    const permissions = within(screen.getByRole('dialog', { name: 'Permissions' }));
    expect(permissions.getAllByRole('radio')).toHaveLength(2);
    expect(permissions.getByRole('radio', { name: 'Autonomous (Default)' })).toBeVisible();
    expect(permissions.getByRole('radio', { name: 'Supervised' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Permissions' })).toHaveTextContent(
      'Autonomous (Default)'
    );
    expect(screen.queryByText('Temporary Full Access')).not.toBeInTheDocument();
  });

  it.each(['4h', 'until-task-end'] as const)(
    'clears a persisted %s lease when switching in either direction',
    (duration) => {
      grantBotFullAccessLease(botKey, duration);
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey].lease).not.toBeNull();
      render(<BotProfileSettingsPanel language="zh" controller={controller()} />);
      fireEvent.click(screen.getByRole('button', { name: '权限级别' }));
      const permissions = within(screen.getByRole('dialog', { name: '权限级别' }));
      fireEvent.click(permissions.getByRole('radio', { name: '逐步审批' }));
      expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'supervised', lease: null });
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey]).toEqual({
        posture: 'supervised',
        lease: null,
      });
      expect(permissions.getByRole('radio', { name: '逐步审批' })).toHaveAttribute(
        'aria-checked',
        'true'
      );

      cleanup();
      grantBotFullAccessLease(botKey, duration);
      setBotBasePermissionPosture(botKey, 'supervised');
      render(<BotProfileSettingsPanel language="zh" controller={controller()} />);
      fireEvent.click(screen.getByRole('button', { name: '权限级别' }));
      fireEvent.click(screen.getByRole('radio', { name: '自治巡航（默认）' }));
      expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'autonomous', lease: null });
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey]).toEqual({
        posture: 'autonomous',
        lease: null,
      });
      expect(screen.getByRole('radio', { name: '自治巡航（默认）' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    }
  );
});
