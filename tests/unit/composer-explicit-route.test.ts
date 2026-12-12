import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

const sourceRoot = path.resolve('runtime/oria-engine');
const bootstrap = String.raw`
import asyncio, importlib.util, logging, os, socket, sys, tempfile, threading, time
from types import SimpleNamespace as NS

home = tempfile.TemporaryDirectory()
os.environ['ORIA_CORE_HOME'] = home.name
sys.path.insert(0, sys.argv[1])
logging.disable(logging.CRITICAL)
# A missed fake edge must fail rather than use developer credentials or the network.
forbidden_calls = []
def forbidden(*args, **kwargs):
    forbidden_calls.append((args, kwargs))
    raise AssertionError('unexpected network or fallback dispatch')
socket.socket.connect = forbidden
socket.create_connection = forbidden
import agent.auxiliary_client as client
import agent.aux_accounting as accounting
import oria_core_cli.config as config
config.load_config_readonly = lambda: {}
config.load_config = lambda: {}
config.get_custom_provider_extra_headers = lambda base: {}
accounting.record_aux_usage = lambda *args, **kwargs: None
client._select_pool_entry = lambda provider: (False, None)
client._aux_openrouter_settings = lambda: (False, None)
client._get_provider_chain = forbidden
client._resolve_auto_route = forbidden
client._try_configured_fallback_chain = forbidden
client._try_main_fallback_chain = forbidden
client._try_payment_fallback = forbidden
client._try_main_agent_model_fallback = forbidden
client._get_cached_client = forbidden
client._resolve_api_key_provider = forbidden
client.async_call_llm = forbidden

spec = importlib.util.spec_from_file_location('composer_under_test', os.path.join(sys.argv[1], 'tui_gateway/oria_composer.py'))
composer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(composer)
created = []
def fake_client(*, api_key, base_url, **kwargs):
    entry = {'key': api_key, 'base': base_url, 'requests': []}
    created.append(entry)
    def create(**request):
        entry['requests'].append(request)
        return NS(choices=[NS(message=NS(content='Polished by the configured model'), finish_reason='stop')], model=request['model'], usage=None)
    return NS(api_key=api_key, base_url=base_url, chat=NS(completions=NS(create=create)))
client._create_openai_client = fake_client
client._scoped_key_env = lambda name: {'AUX_TEST_KEY': 'FAKE_AUX_ENV_KEY'}.get(name, '')

async def rewrite(main, auxiliary):
    event = threading.Event()
    async def complete(**kwargs):
        return await asyncio.to_thread(composer._complete_explicit, kwargs['route'], kwargs['messages'], event)
    return await composer.generate_rewrite('draft', 'en', main, auxiliary, complete, composer._rewrite_text)
`;

function runProbe(script: string): string {
  return execFileSync(
    hostPythonExecutable!,
    [
      '-B',
      '-c',
      bootstrap + script + '\nassert not forbidden_calls, forbidden_calls\n',
      sourceRoot,
    ],
    {
      encoding: 'utf8',
      timeout: 8000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    }
  );
}

describe.skipIf(!hostRuntimeAvailable)('composer explicit provider attempts', () => {
  it('preserves an inline auxiliary key without inheriting main credentials', () => {
    expect(
      runProbe(String.raw`
result = asyncio.run(rewrite(
    {'provider': 'openrouter', 'model': 'vendor/main', 'api_key': 'FAKE_MAIN_KEY'},
    {'provider': 'openrouter', 'model': 'vendor/aux', 'api_key': 'FAKE_AUX_KEY'},
))
assert result == 'Polished by the configured model'
assert len(created) == 1, created
assert created[0]['key'] == 'FAKE_AUX_KEY', created
assert created[0]['requests'][0]['model'] == 'vendor/aux', created
assert created[0]['requests'][0]['stream'] is True
print('inline auxiliary key passed')
`)
    ).toContain('inline auxiliary key passed');
  });

  it('keeps the configured model identity through canonical provider normalization', () => {
    expect(
      runProbe(String.raw`
result = asyncio.run(rewrite({'provider':'custom','model':'custom/model-a','base_url':'https://explicit.invalid/v1','api_key':'FAKE_KEY'}, {}))
assert result == 'Polished by the configured model', result
assert created[0]['requests'][0]['model'] == 'model-a', created
print('canonical model identity passed')
`)
    ).toContain('canonical model identity passed');
  });

  it('uses the configured aggregator when the active main model is a MoA preset', () => {
    expect(
      runProbe(String.raw`
client._resolve_moa_aggregator = lambda model: ('openrouter','vendor/aggregator')
client._scoped_key_env = lambda name: 'AGGREGATOR_KEY' if name == 'OPENROUTER_API_KEY' else ''
result = asyncio.run(rewrite({'provider':'moa','model':'my-preset','base_url':'moa://my-preset','api_key':'FACADE_KEY'}, {}))
assert result == 'Polished by the configured model', result
assert created[0]['requests'][0]['model'] == 'vendor/aggregator', created
assert created[0]['key'] != 'FACADE_KEY', created
print('configured aggregator passed')
`)
    ).toContain('configured aggregator passed');
  });

  it('preserves the auxiliary endpoint, scoped key source, and wire mode', () => {
    expect(
      runProbe(String.raw`
wrapped = []
original_wrap = client._wrap_transport
def wrap(req, raw, model, base='', key=''):
    wrapped.append((req.api_mode, base, key))
    return original_wrap(req, raw, model, base, key)
client._wrap_transport = wrap
result = asyncio.run(rewrite(
    {'provider': 'openrouter', 'model': 'vendor/main', 'api_key': 'FAKE_MAIN_KEY'},
    {'provider': 'auto', 'model': 'aux-model', 'base_url': 'https://aux.invalid/v1', 'key_env': 'AUX_TEST_KEY', 'api_mode': 'chat_completions'},
))
assert result == 'Polished by the configured model'
assert len(created) == 1 and created[0]['key'] == 'FAKE_AUX_ENV_KEY', created
assert created[0]['base'] == 'https://aux.invalid/v1', created
assert wrapped == [('chat_completions', 'https://aux.invalid/v1', 'FAKE_AUX_ENV_KEY')], wrapped
print('auxiliary endpoint key and wire passed')
`)
    ).toContain('auxiliary endpoint key and wire passed');
  });

  it('uses a configured task key_env ahead of an inherited main key', () => {
    expect(
      runProbe(String.raw`
result = asyncio.run(rewrite(
    {'provider': 'openrouter', 'model': 'vendor/main', 'api_key': 'FAKE_MAIN_KEY'},
    {'provider': 'auto', 'model': 'vendor/aux', 'api_key_env': 'AUX_TEST_KEY'},
))
assert result == 'Polished by the configured model'
assert len(created) == 1 and created[0]['key'] == 'FAKE_AUX_ENV_KEY', created
print('task key source precedence passed')
`)
    ).toContain('task key source precedence passed');
  });

  it('tries only auxiliary then main when the explicit provider cannot build a client', () => {
    expect(
      runProbe(String.raw`
original_resolve = client.resolve_provider_client
resolved = []
def resolve(provider, **kwargs):
    resolved.append((provider, kwargs['model']))
    return original_resolve(provider, **kwargs)
client.resolve_provider_client = resolve
result = asyncio.run(rewrite(
    {'provider': 'custom', 'model': 'main-model', 'base_url': 'https://main.invalid/v1', 'api_key': 'FAKE_MAIN_KEY'},
    {'provider': 'openrouter', 'model': 'vendor/aux', 'fallback_chain': [{'provider': 'third-vendor', 'model': 'third-model'}]},
))
assert result == 'Polished by the configured model'
assert resolved == [('openrouter', 'vendor/aux'), ('custom', 'main-model')], resolved
assert len(created) == 1 and created[0]['base'] == 'https://main.invalid/v1', created
created.clear()
assert asyncio.run(rewrite({}, {})) is None
assert asyncio.run(rewrite({'provider': 'custom', 'model': 'missing-endpoint'}, {})) is None
assert not created
print('explicit auxiliary then main only passed')
`)
    ).toContain('explicit auxiliary then main only passed');
  });

  it('closes the actual protected provider stream and returns promptly after cancellation', () => {
    expect(
      runProbe(String.raw`
started, closed, cancel = threading.Event(), threading.Event(), threading.Event()
class Chunks:
    def __iter__(self): return self
    def __next__(self):
        started.set()
        time.sleep(.02)
        return NS(choices=[NS(index=0, delta=NS(content='piece', role=None, tool_calls=None), finish_reason=None)], usage=None, id='fake', model='main')
    def close(self): closed.set()
def stream_client(*, api_key, base_url, **kwargs):
    return NS(api_key=api_key, base_url=base_url, chat=NS(completions=NS(create=lambda **kwargs: Chunks())))
client._create_openai_client = stream_client
outcomes = []
def owner():
    try:
        value = composer._complete_explicit({'provider': 'custom', 'model': 'main', 'base_url': 'https://main.invalid/v1', 'api_key': 'FAKE_MAIN_KEY'}, [{'role': 'user', 'content': 'draft'}], cancel)
        outcomes.append(value)
    except client.AuxiliaryExplicitCancellation:
        outcomes.append(None)
worker = threading.Thread(target=owner, daemon=True)
worker.start()
assert started.wait(3), 'provider was never dispatched'
cancel.set()
worker.join(.5)
assert not worker.is_alive(), 'cancelled RPC still waits for the provider'
assert outcomes == [None], outcomes
assert closed.wait(.5), 'cancelled provider stream was not closed'
print('actual protected stream cancellation passed')
`)
    ).toContain('actual protected stream cancellation passed');
  });

  it('does not discover cloud providers for endpoint-less custom aliases', () => {
    expect(
      runProbe(String.raw`
client._try_custom_endpoint = lambda: (None, None)
client._resolve_api_key_provider = forbidden
for provider in ('ollama', 'vllm', 'custom:'):
    assert asyncio.run(rewrite({}, {'provider': provider, 'model': 'local-model'})) is None
assert not created
print('custom alias discovery rejection passed')
`)
    ).toContain('custom alias discovery rejection passed');
  });

  it('does not dispatch inference after cancellation during client resolution', () => {
    expect(
      runProbe(String.raw`
resolving, release, settled, cancel = threading.Event(), threading.Event(), threading.Event(), threading.Event()
def blocked_client(**kwargs):
    resolving.set()
    assert release.wait(2), 'controlled client resolution was never released'
    return fake_client(**kwargs)
client._create_openai_client = blocked_client
protected = client._run_protected_sync_provider_call
def tracked_protected(callback, kwargs):
    def tracked(values):
        try: return callback(values)
        finally: settled.set()
    return protected(tracked, kwargs)
client._run_protected_sync_provider_call = tracked_protected
outcomes = []
worker = threading.Thread(target=lambda: outcomes.append(composer._complete_explicit(
    {'provider':'custom', 'model':'main-model', 'base_url':'https://main.invalid/v1', 'api_key':'FAKE_MAIN_KEY'},
    [{'role':'user', 'content':'draft'}], cancel)), daemon=True)
worker.start()
assert resolving.wait(2)
cancel.set()
worker.join(.5)
assert not worker.is_alive() and outcomes == [None], outcomes
release.set()
assert settled.wait(1), 'provider attempt did not settle after client construction'
assert len(created) == 1 and created[0]['requests'] == [], created
print('cancelled client resolution does not dispatch passed')
`)
    ).toContain('cancelled client resolution does not dispatch passed');
  });

  it('keeps a failed auxiliary provider request within the auxiliary then main policy', () => {
    expect(
      runProbe(String.raw`
def fail_auxiliary(*, api_key, base_url, **kwargs):
    result = fake_client(api_key=api_key, base_url=base_url, **kwargs)
    if base_url == 'https://aux.invalid/v1':
        def unavailable(**request):
            created[-1]['requests'].append(request)
            raise ConnectionError('controlled provider outage')
        result.chat.completions.create = unavailable
    return result
client._create_openai_client = fail_auxiliary
result = asyncio.run(rewrite(
    {'provider': 'custom', 'model': 'main-model', 'base_url': 'https://main.invalid/v1', 'api_key': 'FAKE_MAIN_KEY'},
    {'provider': 'custom', 'model': 'aux-model', 'base_url': 'https://aux.invalid/v1', 'api_key': 'FAKE_AUX_KEY', 'fallback_chain': [{'provider': 'third-vendor', 'model': 'third-model'}]},
))
assert result == 'Polished by the configured model'
assert [entry['base'] for entry in created] == ['https://aux.invalid/v1', 'https://main.invalid/v1'], created
assert [len(entry['requests']) for entry in created] == [1, 1], created
print('failed explicit request fallback policy passed')
`)
    ).toContain('failed explicit request fallback policy passed');
  });

  it('rejects guest credentials and a resolver-returned welcome endpoint before inference', () => {
    expect(
      runProbe(String.raw`
main = {'provider': 'custom', 'model': 'main-model', 'base_url': 'https://main.invalid/v1', 'api_key': 'FAKE_MAIN_KEY'}
client._resolve_nous_runtime_api = lambda: ('FAKE_GUEST_KEY', 'https://welcome-api.nousresearch.com/v1')
result = asyncio.run(rewrite(main, {'provider': 'nous', 'model': 'aux-model'}))
assert result == 'Polished by the configured model'
assert len(created) == 1 and created[0]['base'] == 'https://main.invalid/v1', created
created.clear()
client._try_nous = lambda **kwargs: (fake_client(api_key='FAKE_GUEST_KEY', base_url='https://welcome-api.nousresearch.com/v1'), 'aux-model')
result = asyncio.run(rewrite(main, {'provider': 'nous', 'model': 'aux-model', 'api_key': 'FAKE_CONFIGURED_KEY'}))
assert result == 'Polished by the configured model'
assert len(created) == 2, created
assert created[0]['requests'] == [], created
assert len(created[1]['requests']) == 1 and created[1]['base'] == 'https://main.invalid/v1', created
created.clear()
client._read_main_provider = lambda: 'nous'
result = asyncio.run(rewrite(main, {'provider': 'main', 'model': 'aux-model', 'api_key': 'FAKE_CONFIGURED_KEY'}))
assert result == 'Polished by the configured model'
assert all(not entry['requests'] for entry in created if 'welcome-api.nousresearch.com' in entry['base']), created
print('guest and welcome route rejection passed')
`)
    ).toContain('guest and welcome route rejection passed');
  });

  it('dispatches rewrite and cancellation on the canonical gateway without blocking its socket', () => {
    expect(
      runProbe(String.raw`
from gateway.session_controls import AuthorityConnection
from gateway.session_contract import Principal
from oria_core_state_runtime import RuntimeStoreError

class Transport:
    def __init__(self): self.frames = []
    async def write_async(self, frame): self.frames.append(frame)

checks = []
def authorize(actor, ref, capability):
    checks.append((ref.session_id, capability))
    if ref.session_id != 'owned-session' or capability not in actor.capabilities:
        raise RuntimeStoreError('permission_denied')

async def check():
    transport = Transport()
    authority = NS(profile_id=home.name, sessions={'owned-session': NS(), 'foreign-session': NS()}, retired=False, retiring=False,
                   runner=None, authorize=authorize, agent=lambda ref: NS(provider='custom', model='session-model', base_url='https://session.invalid/v1', api_key='FAKE_SESSION_KEY'))
    connection = object.__new__(AuthorityConnection)
    connection.authority, connection.transport = authority, transport
    connection.actor = Principal('fixture-owner', home.name, frozenset({'session:read'}), 'fixture-transport')
    connection._operator, connection._identity, connection._siblings = False, {}, {}
    client._get_auxiliary_task_config = lambda task: {}
    assert 'composer.rewrite' in connection.handlers()
    result = await connection.dispatch({'jsonrpc':'2.0', 'id':'rewrite', 'method':'composer.rewrite', 'params':{
        'session_id':'owned-session', 'request_id':'owned-rewrite', 'input':'draft', 'language':'en', 'provider':'wrong-provider', 'model':'wrong-model'}})
    assert result is None, result  # DeferredReply returns control before model completion.
    async with asyncio.timeout(3):
        while not transport.frames: await asyncio.sleep(.01)
    assert transport.frames == [{'jsonrpc':'2.0','id':'rewrite','result':{'suggestion':'Polished by the configured model'}}], transport.frames
    assert created[0]['base'] == 'https://session.invalid/v1' and created[0]['requests'][0]['model'] == 'session-model', created
    assert ('owned-session', 'session:read') in checks
    client._resolve_custom_runtime = lambda: ('https://utility.invalid/v1', 'FAKE_UTILITY_KEY', None)
    client._get_auxiliary_task_config = lambda task: {'provider':'unused', 'model':'old-oneshot'}
    await connection.dispatch({'jsonrpc':'2.0', 'id':'fast-rewrite', 'method':'composer.rewrite','params':{
        'session_id':'owned-session','request_id':'fast-rewrite','input':'draft',
        'provider':'custom','model':'fast-model','prefer_model':True}})
    async with asyncio.timeout(3):
        while len(transport.frames) < 2: await asyncio.sleep(.01)
    assert transport.frames[-1]['result'] == {'suggestion':'Polished by the configured model'}, transport.frames
    assert created[-1]['base'] == 'https://utility.invalid/v1' and created[-1]['requests'][0]['model'] == 'fast-model', created
    denied = await connection.dispatch({'jsonrpc':'2.0','id':'foreign','method':'composer.rewrite','params':{
        'session_id':'foreign-session','request_id':'foreign','input':'draft'}})
    assert denied['error']['message'] == 'permission_denied', denied
    before = len(created)
    cancelled = await connection.dispatch({'jsonrpc':'2.0','id':'cancel','method':'composer.rewrite.cancel','params':{'request_id':'draft-cancel'}})
    assert cancelled['result'] == {'status':'cancelled'}, cancelled
    await connection.dispatch({'jsonrpc':'2.0','id':'cancelled-draft','method':'composer.rewrite','params':{
        'request_id':'draft-cancel','input':'draft','provider':'openrouter','model':'vendor/main'}})
    async with asyncio.timeout(3):
        while len(transport.frames) < 3: await asyncio.sleep(.01)
    assert transport.frames[-1]['result'] == {'suggestion':None}, transport.frames
    assert len(created) == before, created
asyncio.run(check())
print('canonical gateway composer dispatch passed')
`)
    ).toContain('canonical gateway composer dispatch passed');
  });
});
