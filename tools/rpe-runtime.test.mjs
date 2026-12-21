import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkReport } from './rpe-preflight/acceptance.mjs';

const names = ['cloudpickle', 'et-xmlfile', 'openpyxl', 'rpe-harness'];
const hash = 'a'.repeat(64);
const pins = (version = '2.4.2') =>
  names.map(
    (name) => `${name}==${name === 'rpe-harness' ? version : '2.0.0'} --hash=sha256:${hash}`
  );

async function withVerifier(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'oria-rpe-lock-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tools = path.join(root, 'tools');
  const wheels = path.join(root, 'runtime', 'rpe-wheels');
  mkdirSync(tools);
  mkdirSync(wheels, { recursive: true });
  for (const file of ['rpe-runtime.mjs', 'oria-core-verification-isolation.mjs']) {
    copyFileSync(new URL(file, import.meta.url), path.join(tools, file));
  }
  const { verifyRpeRuntime } = await import(
    pathToFileURL(path.join(tools, 'rpe-runtime.mjs')).href
  );
  return (lines) => {
    writeFileSync(path.join(wheels, 'requirements.txt'), lines.join('\r\n') + '\r\n');
    // A deliberately absent interpreter proves valid lock syntax reaches the
    // existing Python verification gate; invalid syntax must fail before spawn.
    return verifyRpeRuntime(path.join(root, 'absent-python'), process.env);
  };
}

test('stable RPE pin and a canonical RPE-only RC pin reach runtime verification', async (t) => {
  const verify = await withVerifier(t);
  for (const version of ['2.4.2', '2.4.3rc1', '2.4.3rc27']) {
    assert.throws(() => verify(pins(version)), /RPE runtime check failed.*ENOENT/, version);
  }
});

test('malformed or non-canonical RPE RC pins fail before runtime verification', async (t) => {
  const verify = await withVerifier(t);
  for (const version of [
    '2.4.3rc',
    '2.4.3rc0',
    '2.4.3rc01',
    '2.4.3RC1',
    '2.4rc1',
    '2.4.03rc1',
    '2.4.3-rc.1',
    '2.4.3rc1+local',
    '2.4.3rc1234567',
  ]) {
    assert.throws(() => verify(pins(version)), /^Error: Invalid RPE runtime lock$/, version);
  }
});

test('dependencies remain stable-only, and each required exact hash pin appears once', async (t) => {
  const verify = await withVerifier(t);
  for (const lines of [
    [pins()[0].replace('2.0.0', '2..0'), ...pins().slice(1)],
    [pins()[0].replace('2.0.0', '2.0.0rc1'), ...pins().slice(1)],
    [...pins().slice(0, 3), pins()[3].slice(0, -1)],
    pins().slice(0, 3),
    [...pins(), pins()[3]],
    [...pins(), pins()[3].replace('rpe-harness', 'unknown-package')],
  ]) {
    assert.throws(() => verify(lines), /^Error: Invalid RPE runtime lock$/, lines.join('\n'));
  }
});

test('release proof requires unique passing roundtrip and approval tests', () => {
  const roundtrip = {
    title: 'switches from bundled to candidate and back on one disposable ledger',
    status: 'passed',
  };
  const approval = {
    title:
      'blocks pending approval, unconsumed confirmation, admission and uncertain worker cleanup',
    status: 'passed',
  };
  const report = (...assertionResults) => ({ testResults: [{ assertionResults }] });
  assert.equal(checkReport(report(roundtrip, approval), 'candidate'), 2);
  for (const invalid of [
    report(),
    report(roundtrip),
    report(roundtrip, approval, approval),
    report({ ...roundtrip, status: 'skipped' }, approval),
    report(roundtrip, { ...approval, status: 'pending' }),
    report(roundtrip, approval, { title: 'Host', status: 'failed' }),
  ])
    assert.throws(() => checkReport(invalid, 'candidate'));
  assert.throws(() => checkReport(report(roundtrip, approval), 'bundled'), /previous Oria bundle/);
});
