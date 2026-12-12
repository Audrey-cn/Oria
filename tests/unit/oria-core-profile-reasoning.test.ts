import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

describe.skipIf(!hostRuntimeAvailable)('Profile reasoning effort runtime persistence', () => {
  it('writes and reads the named Profile effort while preserving the default Profile and unrelated settings', () => {
    const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'newcc-profile-effort-'));
    try {
      const script = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
home = Path(sys.argv[2]) / '.hermes'
writer = home / 'profiles' / 'writer'
writer.mkdir(parents=True)
(home / 'config.yaml').write_text('agent:\n  reasoning_effort: low\n')
(writer / 'config.yaml').write_text('# preserve this comment\nagent:\n  max_turns: 17\n  reasoning_overrides:\n    edge-model: low\n    other-model: minimal\nmodel:\n  provider: custom-edge\n  default: edge-model\n')
import tui_gateway.server as server
from tui_gateway.contracts import METHODS
from oria_core_yaml import safe_load
before_snapshot = server._methods['profiles.describe'](0, {'name': 'writer'})
assert before_snapshot['result']['reasoning_effort'] == 'low', before_snapshot
request = {'name': 'writer', 'reasoning_effort': 'high'}
METHODS['profiles.configure'].params.model_validate(request)
receipt = server._methods['profiles.configure'](1, request)
assert receipt['result']['applied']['reasoning'] is True, receipt
snapshot = server._methods['profiles.describe'](2, {'name': 'writer'})
assert snapshot['result']['reasoning_effort'] == 'high', snapshot
METHODS['profiles.describe'].result.model_validate(snapshot['result'])
text = (writer / 'config.yaml').read_text()
config = safe_load(text)
assert config['agent']['reasoning_effort'] == 'high', config
assert config['agent']['max_turns'] == 17, config
assert config['agent']['reasoning_overrides']['edge-model'] == 'high', config
assert config['agent']['reasoning_overrides']['other-model'] == 'minimal', config
assert config['model']['default'] == 'edge-model', config
assert '# preserve this comment' in text, text
assert safe_load((home / 'config.yaml').read_text())['agent']['reasoning_effort'] == 'low'
before = text
invalid = server._methods['profiles.configure'](3, {'name': 'writer', 'reasoning_effort': 'invented'})
assert 'error' in invalid, invalid
assert (writer / 'config.yaml').read_text() == before
print(json.dumps({'saved': True, 'isolated': True, 'invalidRejected': True}), file=sys.__stdout__)
`;
      const result = spawnSync(
        hostPythonExecutable!,
        ['-I', '-B', '-c', script, path.resolve('runtime/oria-engine'), fixtureRoot],
        {
          encoding: 'utf8',
          timeout: 20_000,
          env: {
            ...process.env,
            HOME: fixtureRoot,
            ORIA_CORE_HOME: path.join(fixtureRoot, '.hermes'),
            ORIA_CORE_TEST_ISOLATION: '1',
          },
        }
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toContain('"isolated": true');
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 25_000);
});
