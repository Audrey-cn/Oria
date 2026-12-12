import { afterEach, describe, expect, it } from 'vitest';
import { sandboxService } from '@electron/modules/sandbox/service';
import { DEFAULT_SANDBOX_CONFIG } from '@electron/modules/sandbox/types';
import {
  createAuthorizedExecutionAuthority,
  permissionRequestFingerprint,
} from '@electron/modules/execution-policy';

describe('sandboxService', () => {
  afterEach(() => sandboxService.configure(DEFAULT_SANDBOX_CONFIG));

  it('keeps only resource-isolation configuration', () => {
    expect(sandboxService.getConfig()).toEqual(DEFAULT_SANDBOX_CONFIG);
    expect(sandboxService.configure({ level: 'container' }).level).toBe('container');
  });

  it.each([
    'rm -rf /',
    'curl https://github.com',
    'neutral-agent-cli --version',
    'printf ok | sed s/ok/done/',
  ])('does not duplicate permission policy for %s', (command) => {
    expect(sandboxService.validateCommand(command).allowed).toBe(true);
  });

  it('keeps only structural command validation', () => {
    expect(sandboxService.validateCommand('   ')).toMatchObject({ allowed: false });
  });

  it('canonicalizes but does not deny paths outside a workspace', () => {
    expect(sandboxService.validateFilePath('/etc/passwd', '/workspace')).toMatchObject({
      allowed: true,
    });
  });

  it('fails closed before isolated spawn without a unified token', () => {
    const authority = createAuthorizedExecutionAuthority();
    sandboxService.setAuthorizationVerifier(authority.verifier);
    expect(() => sandboxService.spawnIsolated('echo', ['hello'])).toThrow(
      'Authorized execution is required.'
    );
  });

  it('binds isolated spawn to the actual command, args, and cwd and consumes once', () => {
    const authority = createAuthorizedExecutionAuthority();
    sandboxService.setAuthorizationVerifier(authority.verifier);
    const cwd = process.cwd();
    const command = process.execPath;
    const args = ['-e', 'setTimeout(() => {}, 1000)'];
    const claims = {
      requestId: 'request-sandbox',
      toolCallId: 'call-sandbox',
      runId: 'run-sandbox',
      normalizedRuleKey: 'sandbox.execute',
      policyFingerprint: 'policy-v1',
      requestFingerprint: permissionRequestFingerprint(
        'sandbox.spawn',
        { command, args, cwd },
        cwd
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(claims), claims);

    expect(() =>
      sandboxService.spawnIsolated(command, args, {
        cwd,
        receipt,
        authorizationClaims: { ...claims, toolCallId: 'caller-tampered' },
      })
    ).toThrow('Authorized execution is required.');
    expect(() =>
      sandboxService.spawnIsolated(command, ['-e', 'process.exit(0)'], {
        cwd,
        receipt,
        authorizationClaims: claims,
      })
    ).toThrow('Authorized execution is required.');
    const execution = sandboxService.spawnIsolated(command, args, {
      cwd,
      receipt,
      authorizationClaims: claims,
    });
    expect(() =>
      sandboxService.spawnIsolated(command, args, {
        cwd,
        receipt,
        authorizationClaims: claims,
      })
    ).toThrow('Authorized execution is required.');
    execution.kill();
  });
});
