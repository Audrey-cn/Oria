import { expect, test } from '@playwright/test';
import { launchElectronApp } from './electron-launch';

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

test('runtime desktop capability flags control the real main-process invocation', async () => {
  const launched = await launchElectronApp();
  try {
    const result = await launched.page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const initial = {
        computerUse: await api.featureFlags?.isEnabled('enableComputerUse'),
        ssh: await api.featureFlags?.isEnabled('enableSSH'),
      };

      await api.featureFlags?.set('enableComputerUse', false);
      await api.featureFlags?.set('enableSSH', false);
      const disabled = {
        computerUseFlag: await api.featureFlags?.isEnabled('enableComputerUse'),
        sshFlag: await api.featureFlags?.isEnabled('enableSSH'),
        computerUseError: '',
        sshError: '',
      };
      try {
        await api.computerUse.getState();
      } catch (error) {
        disabled.computerUseError = error instanceof Error ? error.message : String(error);
      }
      try {
        await api.ssh.list();
      } catch (error) {
        disabled.sshError = error instanceof Error ? error.message : String(error);
      }

      await api.featureFlags?.set('enableComputerUse', true);
      await api.featureFlags?.set('enableSSH', true);
      const enabled = {
        computerUseFlag: await api.featureFlags?.isEnabled('enableComputerUse'),
        sshFlag: await api.featureFlags?.isEnabled('enableSSH'),
        computerUseState: await api.computerUse.getState(),
        sshRegistry: await api.ssh.list(),
      };
      return { initial, disabled, enabled };
    });

    expect(result.initial).toEqual({ computerUse: true, ssh: true });
    expect(result.disabled).toMatchObject({
      computerUseFlag: false,
      sshFlag: false,
      computerUseError: expect.stringMatching(/enableComputerUse|not available|disabled/i),
      sshError: expect.stringMatching(/enableSSH|not available|disabled/i),
    });
    expect(result.enabled).toMatchObject({
      computerUseFlag: true,
      sshFlag: true,
      computerUseState: { isActive: false },
      sshRegistry: { connections: [] },
    });
  } finally {
    await launched.cleanup();
  }
});

test('startup environment false remains authoritative until an explicit runtime enable', async () => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_FLAG_ENABLECOMPUTERUSE: 'false',
      NEW_CC_FLAG_ENABLESSH: 'false',
    },
  });
  try {
    const result = await launched.page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const startup = {
        computerUse: await api.featureFlags?.isEnabled('enableComputerUse'),
        ssh: await api.featureFlags?.isEnabled('enableSSH'),
        computerUseError: '',
        sshError: '',
      };
      try {
        await api.computerUse.getState();
      } catch (error) {
        startup.computerUseError = error instanceof Error ? error.message : String(error);
      }
      try {
        await api.ssh.list();
      } catch (error) {
        startup.sshError = error instanceof Error ? error.message : String(error);
      }

      await api.featureFlags?.set('enableComputerUse', true);
      await api.featureFlags?.set('enableSSH', true);
      return {
        startup,
        computerUseState: await api.computerUse.getState(),
        sshRegistry: await api.ssh.list(),
      };
    });

    expect(result.startup).toMatchObject({
      computerUse: false,
      ssh: false,
      computerUseError: expect.stringMatching(/enableComputerUse|not available|disabled/i),
      sshError: expect.stringMatching(/enableSSH|not available|disabled/i),
    });
    expect(result.computerUseState).toMatchObject({ isActive: false });
    expect(result.sshRegistry).toEqual({ connections: [] });
  } finally {
    await launched.cleanup();
  }
});
