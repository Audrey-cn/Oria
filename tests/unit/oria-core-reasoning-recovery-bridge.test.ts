import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

const recoveryScript = String.raw`
import json, sys
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from agent.chat_completion_helpers import _reasoning_config_for_wire
from agent.error_classifier import FailoverReason, classify_api_error
from agent.turn_recovery import recover_after_classification
from agent.turn_retry_state import TurnRetryState
import tui_gateway.server as gateway

case = json.loads(sys.argv[2])
events = []
class ApiError(Exception):
    status_code = 400
    def __init__(self, message):
        super().__init__(message)
        self.message = message
        self.body = {'error': {'message': message, 'type': 'invalid_request_error'}}

class Agent:
    provider = 'custom'
    model = 'fixture-model'
    api_mode = 'chat_completions'
    base_url = 'http://relay.invalid/v1'
    log_prefix = ''
    _reasoning_effort_rejected = False
    _reasoning_disable_rejected = False
    _reasoning_floor_required = False
    _ephemeral_reasoning_off = False
    def __init__(self):
        self.reasoning_config = case['config']
        self.callback_attempts = 0
    def _recover_with_credential_pool(self, **kwargs):
        return False, False
    def _vprint(self, *args, **kwargs):
        pass
    def status_callback(self, kind, text):
        self.callback_attempts += 1
        if case.get('callbackThrows'):
            raise RuntimeError('fixture callback failure')
        gateway._status_update('fixture-session', kind, text)

agent = Agent()
before = _reasoning_config_for_wire(agent)
error = ApiError(case['message'])
classified = classify_api_error(error, provider=agent.provider, model=agent.model)
assert classified.reason == FailoverReason.reasoning_mandatory, classified
retry = TurnRetryState()
with patch.object(gateway, '_emit', lambda event, sid, payload: events.append(
    {'event': event, 'sessionId': sid, 'payload': payload}
)), patch('oria_core_cli.models_reasoning_caps.refresh_reasoning_caps_async', lambda provider: None):
    recovered = recover_after_classification(
        agent, error, classified, retry, status_code=400, error_context={}, messages=[], api_messages=[]
    )
    repeated = recover_after_classification(
        agent, error, classified, retry, status_code=400, error_context={}, messages=[], api_messages=[]
    )
next_agent = Agent()
next_agent.reasoning_config = None
same_route_default = _reasoning_config_for_wire(next_agent)
next_agent.reasoning_config = {'enabled': True, 'effort': 'high'}
same_route_explicit = _reasoning_config_for_wire(next_agent)
other_routes = {}
for key, value in {'provider': 'other-provider', 'model': 'other-model',
                   'base_url': 'http://other-relay.invalid/v1', 'api_mode': 'codex_responses'}.items():
    other = Agent()
    setattr(other, key, value)
    other.reasoning_config = {'enabled': True, 'effort': 'high'}
    other_routes[key] = _reasoning_config_for_wire(other)
after = _reasoning_config_for_wire(agent)
agent.reasoning_config = {'enabled': True, 'effort': 'high'}
agent.model = 'switched-model'
switched_model = _reasoning_config_for_wire(agent)
agent.model = 'fixture-model'
switched_back = _reasoning_config_for_wire(agent)
legacy_effort = Agent()
legacy_effort.model = 'legacy-effort-model'
legacy_effort.reasoning_config = {'enabled': True, 'effort': 'high'}
legacy_effort._reasoning_effort_rejected = True
legacy_disable = Agent()
legacy_disable.model = 'legacy-disable-model'
legacy_disable.reasoning_config = {'enabled': False, 'effort': 'none'}
legacy_disable._reasoning_disable_rejected = True
legacy_disable._reasoning_floor_required = True
print(json.dumps({'recovered': recovered, 'repeated': repeated, 'before': before,
    'after': after, 'events': events,
    'switchedModel': switched_model, 'switchedBack': switched_back,
    'legacyEffort': _reasoning_config_for_wire(legacy_effort),
    'legacyDisable': _reasoning_config_for_wire(legacy_disable),
    'sameRouteDefault': same_route_default, 'sameRouteExplicit': same_route_explicit,
    'otherRoutes': other_routes,
    'callbackAttempts': agent.callback_attempts,
    'retryAttempted': retry.reasoning_mandatory_retry_attempted}), file=sys.__stdout__)
`;

interface RecoveryCase {
  message: string;
  config: { enabled: boolean; effort: string };
  callbackThrows?: boolean;
}

function recover(input: RecoveryCase) {
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'newcc-reasoning-recovery-'));
  try {
    const result = spawnSync(
      hostPythonExecutable!,
      [
        '-I',
        '-B',
        '-c',
        recoveryScript,
        path.resolve('runtime/oria-engine'),
        JSON.stringify(input),
      ],
      {
        encoding: 'utf8',
        timeout: 20_000,
        env: {
          ...process.env,
          ORIA_CORE_HOME: path.join(fixtureRoot, '.hermes'),
          ORIA_CORE_TEST_ISOLATION: '1',
        },
      }
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return JSON.parse(result.stdout.trim());
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

describe.skipIf(!hostRuntimeAvailable)('Hermes reasoning recovery gateway bridge', () => {
  it.each([
    { enabled: true, effort: 'high' },
    { enabled: false, effort: 'none' },
  ])(
    'notifies gateway when the route rejects reasoning fields with %j',
    (config) => {
      const result = recover({
        config,
        message:
          'Unrecognized request argument supplied: reasoning_effort (private fixture detail)',
      });
      expect(result.recovered).toEqual([true, false]);
      expect(result.repeated).toEqual([false, false]);
      expect(result.after).toBeNull();
      expect(result.retryAttempted).toBe(true);
      expect(result.sameRouteDefault).toBeNull();
      expect(result.sameRouteExplicit).toBeNull();
      expect(result.switchedModel).toEqual({ enabled: true, effort: 'high' });
      expect(result.switchedBack).toBeNull();
      expect(result.legacyEffort).toBeNull();
      expect(result.legacyDisable).toEqual({ enabled: true, effort: 'low' });
      expect(result.callbackAttempts).toBe(1);
      expect(result.otherRoutes).toEqual({
        provider: { enabled: true, effort: 'high' },
        model: { enabled: true, effort: 'high' },
        base_url: { enabled: true, effort: 'high' },
        api_mode: { enabled: true, effort: 'high' },
      });
      expect(result.events).toEqual([
        {
          event: 'status.update',
          sessionId: 'fixture-session',
          payload: {
            kind: 'reasoning_effort.unsupported',
            text: expect.any(String),
          },
        },
      ]);
      expect(result.events[0].payload.text).not.toContain('private fixture detail');
    },
    25_000
  );

  it.each([
    "'reasoning_effort' must be one of: 'low', 'medium', 'high'",
    'Reasoning is mandatory for this endpoint and cannot be disabled',
    "{'error': {'param': 'reasoning.effort', 'error_code': 'invalid_reasoning_effort'}}",
    "Invalid option: expected one of 'low'|'medium'|'high'; 'param': 'reasoning_effort'",
    "reasoning_effort 'none' unsupported; use minimal|low|medium|high|xhigh",
  ])(
    'does not cache a capability rejection for a supported field: %s',
    (message) => {
      const result = recover({ config: { enabled: false, effort: 'none' }, message });
      expect(result.recovered).toEqual([true, false]);
      expect(result.retryAttempted).toBe(true);
      expect(result.callbackAttempts).toBe(0);
      expect(result.events).toEqual([]);
      expect(result.sameRouteDefault).toEqual({ enabled: true, effort: 'medium' });
      expect(result.sameRouteExplicit).toEqual({ enabled: true, effort: 'high' });
    },
    25_000
  );

  it('still omits rejected reasoning fields and retries if the callback fails', () => {
    const result = recover({
      config: { enabled: true, effort: 'high' },
      message: 'Unsupported parameter: reasoning_effort',
      callbackThrows: true,
    });
    expect(result.callbackAttempts).toBe(1);
    expect(result.recovered).toEqual([true, false]);
    expect(result.after).toBeNull();
  }, 25_000);
});
