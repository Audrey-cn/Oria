import { describe, expect, it } from 'vitest';
import {
  parseCommandLine,
  runSafeCommand,
  validateSafeCommand,
} from '@electron/shared/safe-command';
import {
  commandExecutionFingerprint,
  createAuthorizedExecutionAuthority,
} from '@electron/modules/execution-policy';

const claims = {
  requestId: 'request-safe-command',
  toolCallId: 'call-safe-command',
  runId: 'run-safe-command',
  normalizedRuleKey: 'shell.execute',
  policyFingerprint: 'policy-v1',
  requestFingerprint: 'request-v1',
};

function claimsFor(command: string) {
  const cwd = process.cwd();
  return {
    ...claims,
    requestFingerprint: commandExecutionFingerprint('safe-command', command, cwd, undefined, cwd),
  };
}

describe('validateSafeCommand', () => {
  it.each([null, undefined, 123, '', '   '])('rejects invalid structural input %s', (value) => {
    expect(validateSafeCommand(value as never).valid).toBe(false);
  });

  it('rejects commands over the structural size limit', () => {
    expect(validateSafeCommand('a'.repeat(10_001))).toEqual(
      expect.objectContaining({ valid: false })
    );
  });

  it.each([
    'printf ok | sed s/ok/done/',
    'git status && git diff',
    'echo $HOME',
    'curl -I https://github.com',
    'sudo launchctl list',
  ])('does not duplicate policy classification for %s', (command) => {
    expect(validateSafeCommand(command)).toEqual({ valid: true, sanitized: command });
  });
});

describe('parseCommandLine', () => {
  it('preserves quoted arguments for direct execFile callers', () => {
    expect(parseCommandLine('echo "hello world"')).toEqual({
      ok: true,
      command: 'echo',
      args: ['hello world'],
    });
  });

  it('reports unclosed quotes', () => {
    expect(parseCommandLine('echo "unclosed')).toEqual({
      ok: false,
      reason: 'Unclosed quote: "',
    });
  });
});

describe('runSafeCommand', () => {
  it('fails closed without the unified authorization token', async () => {
    await expect(runSafeCommand('echo hello')).resolves.toMatchObject({
      exitCode: null,
      error: 'Authorized execution is required.',
    });
  });

  it('rejects a token from an unrelated authority', async () => {
    const expected = createAuthorizedExecutionAuthority();
    const unrelated = createAuthorizedExecutionAuthority();
    const exactClaims = claimsFor('echo hello');
    const receipt = unrelated.verifier.consume(unrelated.issuer.issue(exactClaims), exactClaims);
    await expect(
      runSafeCommand('echo hello', {
        authorizationVerifier: expected.verifier,
        receipt,
        authorizationClaims: exactClaims,
      })
    ).resolves.toMatchObject({ exitCode: null, error: 'Authorized execution is required.' });
  });

  it('executes after the paired verifier accepts the token', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const exactClaims = claimsFor('echo hello');
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
    await expect(
      runSafeCommand('echo hello', {
        authorizationVerifier: authority.verifier,
        receipt,
        authorizationClaims: exactClaims,
      })
    ).resolves.toMatchObject({ exitCode: 0, stdout: expect.stringContaining('hello') });
  });

  it('rejects command substitution and receipt replay', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const exactClaims = claimsFor('echo approved');
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    await expect(
      runSafeCommand('echo approved', {
        authorizationVerifier: authority.verifier,
        receipt,
        authorizationClaims: { ...exactClaims, runId: 'caller-tampered' },
      })
    ).resolves.toMatchObject({ exitCode: null, error: 'Authorized execution is required.' });
    await expect(
      runSafeCommand('echo substituted', {
        authorizationVerifier: authority.verifier,
        receipt,
        authorizationClaims: exactClaims,
      })
    ).resolves.toMatchObject({ exitCode: null, error: 'Authorized execution is required.' });
    await expect(
      runSafeCommand('echo approved', {
        authorizationVerifier: authority.verifier,
        receipt,
        authorizationClaims: exactClaims,
      })
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      runSafeCommand('echo approved', {
        authorizationVerifier: authority.verifier,
        receipt,
        authorizationClaims: exactClaims,
      })
    ).resolves.toMatchObject({ exitCode: null, error: 'Authorized execution is required.' });
  });
});
