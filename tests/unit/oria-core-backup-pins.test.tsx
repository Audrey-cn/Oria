import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
let OriaBackupPins: typeof import('../../src/features/oria-engine-recovery').OriaBackupPins;
beforeEach(async () => {
  vi.resetModules();
  ({ OriaBackupPins } = await import('../../src/features/oria-engine-recovery'));
});
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';
import { ja } from '../../src/shared/i18n/locales/ja';
import { ko } from '../../src/shared/i18n/locales/ko';
import { fr } from '../../src/shared/i18n/locales/fr';
import { de } from '../../src/shared/i18n/locales/de';
import { es } from '../../src/shared/i18n/locales/es';
import { pt } from '../../src/shared/i18n/locales/pt';
import { ru } from '../../src/shared/i18n/locales/ru';

let renderer: RenderedTree;
afterEach(() => {
  act(() => renderer?.unmount());
  vi.useRealTimers();
});

const ids = {
  newer: '12345678-1234-4123-8123-123456789abc',
  older: '00000000-0000-4000-8000-000000000000',
};
const newer = { id: ids.newer, createdAt: 2_000_000_000, schema: 32, pinned: false, bytes: 1536 };
const older = { id: ids.older, createdAt: 1_000_000_000, schema: 32, pinned: true, bytes: 1048576 };

const button = (text: string) =>
  renderer.root.findAllByType('button').find((b) => b.children.join('').includes(text))!;
const allButtons = () => renderer.root.findAllByType('button');
const json = () => JSON.stringify(renderer.toJSON());

it('lists backups newest first with localized time, human size and a pinned badge', async () => {
  const status = vi.fn(async () => ({ backups: [older, newer] }));
  const setBackupPinned = vi.fn(async () => ({ ok: true }));
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
  await act(async () => {
    renderer = create(<OriaBackupPins language="en" />);
  });
  const text = json();
  expect(text.indexOf(ids.newer)).toBeLessThan(text.indexOf(ids.older));
  expect(text).toContain('1.5 KB');
  expect(text).toContain('1.0 MB');
  expect(text).toContain('Pinned');
  // Exactly the pin controls: one toggle per backup plus refresh. No delete/export.
  expect(
    allButtons()
      .map((b) => b.children.join(''))
      .sort()
  ).toEqual(['Pin', 'Refresh backups', 'Unpin']);
  await act(async () => button('Pin').props.onClick());
  expect(setBackupPinned).toHaveBeenCalledWith({ backupId: ids.newer, pinned: true });
  expect(status).toHaveBeenCalledTimes(2); // list refreshed after the pin
});

it('shows a clear banner per error code and load failures without leaking internals', async () => {
  const setBackupPinned = vi.fn(async () => ({ ok: false, code: 'LOCK_FAILED' }));
  const status = vi.fn(async () => ({ backups: [newer] }));
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
  await act(async () => {
    renderer = create(<OriaBackupPins language="en" />);
  });
  await act(async () => button('Pin').props.onClick());
  expect(json()).toContain('Could not acquire the maintenance lock');
  const cases: Array<[string, string]> = [
    ['BUSY', 'Maintenance is in progress'],
    ['NOT_FOUND', 'Backup not found'],
    ['INVALID', 'Invalid backup selection'],
  ];
  for (const [code, message] of cases) {
    setBackupPinned.mockImplementation(async () => ({ ok: false, code }) as never);
    await act(async () => button('Pin').props.onClick());
    expect(json()).toContain(message);
  }
  // Load errors surface a local message, never the raw failure.
  status.mockRejectedValueOnce(new Error('private path'));
  await act(async () => button('Refresh backups').props.onClick());
  expect(json()).toContain('Could not load backups');
  expect(json()).not.toContain('private path');
});

it('renders an empty state and disables controls while a pin request is in flight', async () => {
  let resolvePin!: (value: { ok: true }) => void;
  const setBackupPinned = vi.fn(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        resolvePin = resolve;
      })
  );
  const status = vi.fn(async () => ({ backups: [] }));
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
  await act(async () => {
    renderer = create(<OriaBackupPins language="en" />);
  });
  expect(json()).toContain('No upgrade backups yet');
  status.mockImplementation(async () => ({ backups: [newer] }));
  await act(async () => button('Refresh backups').props.onClick());
  await act(async () => button('Pin').props.onClick());
  for (const control of allButtons()) expect(control.props.disabled).toBe(true);
  await act(async () => {
    resolvePin({ ok: true });
  });
  for (const control of allButtons()) expect(control.props.disabled).toBe(false);
  expect(setBackupPinned).toHaveBeenCalledWith({ backupId: ids.newer, pinned: true });
});

it('keeps the maintenance tip visible the whole time a pin request is in flight', async () => {
  vi.useFakeTimers();
  let resolvePin!: (value: { ok: true }) => void;
  const setBackupPinned = vi.fn(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        resolvePin = resolve;
      })
  );
  // Polling reports idle: the tip must be kept up by the in-flight request itself.
  const status = vi.fn(async () => ({ backups: [newer], busy: false }));
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
  await act(async () => {
    renderer = create(<OriaBackupPins language="en" />);
  });
  const expectInFlight = () => {
    expect(json()).toContain('Maintenance is in progress');
    for (const control of allButtons().filter((b) => b.props['data-pin-toggle'])) {
      expect(control.props.disabled).toBe(true);
    }
  };
  await act(async () => button('Pin').props.onClick());
  expectInFlight();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expectInFlight();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expectInFlight();
  await act(async () => {
    resolvePin({ ok: true });
  });
  expect(json()).not.toContain('Maintenance is in progress');
  for (const control of allButtons()) expect(control.props.disabled).toBe(false);
  expect(setBackupPinned).toHaveBeenCalledWith({ backupId: ids.newer, pinned: true });
});

it.each(['LOCK_FAILED', 'INVALID'])(
  'keeps the %s banner and the maintenance tip as separate coexisting alerts',
  async (code) => {
    vi.useFakeTimers();
    const banners: Record<string, string> = {
      LOCK_FAILED: 'Could not acquire the maintenance lock',
      INVALID: 'Invalid backup selection',
    };
    const status = vi.fn(async () => ({ backups: [newer], busy: false }));
    const setBackupPinned = vi.fn(async () => ({ ok: false, code }));
    Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    await act(async () => button('Pin').props.onClick());
    // Completed pin error: its banner stays up and the pin toggles re-enable.
    expect(json()).toContain(banners[code]);
    expect(json()).not.toContain('Maintenance is in progress');
    for (const control of allButtons().filter((b) => b.props['data-pin-toggle'])) {
      expect(control.props.disabled).toBe(false);
    }
    // A poll reports maintenance in progress: BOTH banners coexist (the
    // non-BUSY error + the BUSY tip) and the pin toggles disable.
    status.mockResolvedValue({ backups: [newer], busy: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(json()).toContain(banners[code]);
    expect(json()).toContain('Maintenance is in progress');
    for (const control of allButtons().filter((b) => b.props['data-pin-toggle'])) {
      expect(control.props.disabled).toBe(true);
    }
    // Maintenance ends: the BUSY tip drops while the pin error banner remains.
    status.mockResolvedValue({ backups: [newer], busy: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(json()).toContain(banners[code]);
    expect(json()).not.toContain('Maintenance is in progress');
    for (const control of allButtons().filter((b) => b.props['data-pin-toggle'])) {
      expect(control.props.disabled).toBe(false);
    }
  }
);

it('every shipped locale translates the full backup-pin surface', () => {
  const keys = [
    'settings.oriaCoreBackups.title',
    'settings.oriaCoreBackups.desc',
    'settings.oriaCoreBackups.empty',
    'settings.oriaCoreBackups.pinned',
    'settings.oriaCoreBackups.pin',
    'settings.oriaCoreBackups.unpin',
    'settings.oriaCoreBackups.refresh',
    'settings.oriaCoreBackups.loadError',
    'settings.oriaCoreBackups.error.BUSY',
    'settings.oriaCoreBackups.error.LOCK_FAILED',
    'settings.oriaCoreBackups.error.NOT_FOUND',
    'settings.oriaCoreBackups.error.INVALID',
  ];
  for (const [name, pack] of Object.entries({ en, zh, ja, ko, fr, de, es, pt, ru })) {
    for (const key of keys) {
      expect(typeof pack[key], `${name} ${key}`).toBe('string');
      expect(pack[key].length, `${name} ${key}`).toBeGreaterThan(0);
    }
  }
});

it.each(['BUSY', 'LOCK_FAILED'])(
  'persists %s through refresh, polling and remount until another pin attempt',
  async (code) => {
    vi.useFakeTimers();
    const status = vi.fn(async () => ({ backups: [newer], busy: false }));
    const setBackupPinned = vi.fn(async () => ({ ok: false, code }));
    Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    await act(async () => button('Pin').props.onClick());
    const message =
      code === 'BUSY' ? 'Maintenance is in progress' : 'Could not acquire the maintenance lock';
    expect(json()).toContain(message);
    await act(async () => button('Refresh backups').props.onClick());
    expect(json()).toContain(message);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(json()).toContain(message);
    await act(async () => {
      renderer.unmount();
    });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    expect(json()).toContain(message);
    setBackupPinned.mockResolvedValueOnce({ ok: true } as never);
    await act(async () => button('Pin').props.onClick());
    expect(json()).not.toContain(message);
  }
);

it('polls maintenance status and disables pin and unpin with an inline reason before any attempt', async () => {
  vi.useFakeTimers();
  const status = vi.fn(async () => ({ backups: [newer, older], busy: true }));
  const setBackupPinned = vi.fn();
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status, setBackupPinned } } });
  await act(async () => {
    renderer = create(<OriaBackupPins language="en" />);
  });
  expect(json()).toContain('Maintenance is in progress');
  expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('Maintenance');
  for (const control of allButtons().filter((b) => b.props['data-pin-toggle'])) {
    expect(control.props.disabled).toBe(true);
    await act(async () => control.props.onClick());
  }
  expect(setBackupPinned).not.toHaveBeenCalled();
  expect(button('Refresh backups').props.disabled).toBe(false);
  status.mockResolvedValue({ backups: [newer, older], busy: false });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(json()).not.toContain('Maintenance is in progress');
  for (const control of allButtons()) expect(control.props.disabled).toBe(false);
  expect(status).toHaveBeenCalledTimes(2);
  await act(async () => {
    renderer.unmount();
  });
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['BUSY', 'LOCK_FAILED'])(
  'shows late %s after unmount and remount before the pin result arrives',
  async (code) => {
    let resolvePin!: (value: { ok: false; code: string }) => void;
    const setBackupPinned = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePin = resolve;
        })
    );
    Object.assign(window, {
      electronAPI: {
        oriaCoreInitialization: {
          status: vi.fn(async () => ({ backups: [newer], busy: false })),
          setBackupPinned,
        },
      },
    });
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    await act(async () => button('Pin').props.onClick());
    act(() => renderer.unmount());
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    const key = `settings.oriaCoreBackups.error.${code}`;
    expect(json()).not.toContain(en[key]);
    await act(async () => {
      resolvePin({ ok: false, code });
    });
    expect(json()).toContain(en[key]);
    await act(async () => {
      renderer.update(<OriaBackupPins language="zh" />);
    });
    expect(json()).toContain(zh[key]);
    expect(json()).not.toContain(en[key]);
  }
);

it.each(['BUSY', 'LOCK_FAILED'])(
  'shows late %s when the pin result arrives while unmounted, then remounts',
  async (code) => {
    let resolvePin!: (value: { ok: false; code: string }) => void;
    const setBackupPinned = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePin = resolve;
        })
    );
    Object.assign(window, {
      electronAPI: {
        oriaCoreInitialization: {
          status: vi.fn(async () => ({ backups: [newer], busy: false })),
          setBackupPinned,
        },
      },
    });
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    await act(async () => button('Pin').props.onClick());
    act(() => renderer.unmount());
    await act(async () => {
      resolvePin({ ok: false, code });
    });
    await act(async () => {
      renderer = create(<OriaBackupPins language="en" />);
    });
    expect(json()).toContain(en[`settings.oriaCoreBackups.error.${code}`]);
  }
);
