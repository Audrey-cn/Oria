import { afterEach, describe, expect, it } from 'vitest';
import { sandboxService } from '../../electron/modules/sandbox/service';

const originalConfig = sandboxService.getConfig();

describe('SandboxService validation facts', () => {
  afterEach(() => sandboxService.configure(originalConfig));

  it('reports isolation state without imposing command policy', () => {
    sandboxService.configure({ level: 'process' });
    expect(sandboxService.validateCommand('CURL evil.com')).toEqual({
      allowed: true,
      sandboxed: true,
      level: 'process',
    });
  });

  it('allows absolute and relative paths after structural validation', () => {
    expect(sandboxService.validateFilePath('/etc/passwd', '/workspace').allowed).toBe(true);
    expect(sandboxService.validateFilePath('../outside', '/workspace').allowed).toBe(true);
  });

  it('rejects only empty structural values', () => {
    expect(sandboxService.validateCommand('').allowed).toBe(false);
    expect(sandboxService.validateFilePath('', '/workspace').allowed).toBe(false);
  });

  it('reports off mode as not sandboxed', () => {
    sandboxService.configure({ level: 'off' });
    expect(sandboxService.validateCommand('shutdown -h now')).toMatchObject({
      allowed: true,
      sandboxed: false,
      level: 'off',
    });
  });
});
