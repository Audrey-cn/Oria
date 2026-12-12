import { describe, expect, it, vi } from 'vitest';
import manifest from '../../package.json';
import { installWebviewGuard } from '../../electron/modules/sandbox/webview';

describe('Electron release configuration', () => {
  it('sets the hardening fuses and preserves the runtime compatibility fuses', () => {
    expect(manifest.build.electronFuses).toMatchObject({
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      runAsNode: true,
      onlyLoadAppFromAsar: false,
    });
  });

  it('uses the Oria GitHub repository for updates', () => {
    expect(manifest.repository).toEqual({
      type: 'git',
      url: 'https://github.com/Audrey-cn/Oria.git',
    });
    expect(manifest.build.publish).toEqual([
      { provider: 'github', owner: 'Audrey-cn', repo: 'Oria' },
    ]);
  });

  it('excludes node-gyp from packaged dependencies', () => {
    expect(manifest.build.files).toContain('!node_modules/node-gyp/**');
  });
});

describe('webview attachment policy', () => {
  it.each([
    'file:///guest.html',
    'data:text/html,guest',
    'http://127.0.0.1/',
    'https://example.org/',
    '',
  ])('strips guest privileges and cancels attachment for %j', (src) => {
    const on = vi.fn();
    installWebviewGuard({ on });
    expect(on).toHaveBeenCalledWith('will-attach-webview', expect.any(Function));

    const event = { preventDefault: vi.fn() };
    const preferences = {
      preload: '/guest.js',
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
    };
    const [, guard] = on.mock.calls[0];
    guard(event, preferences, { src });

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(preferences).toStrictEqual({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    });
  });
});
