"""Per-turn client surface context carried through canonical admission.

A surface is a fact about ONE turn, never about the session: the same session alternates
between the app window, the HUD and a spoken delegation. It is committed with the admission
row and reaches the model as a note on the user message (api_content sidecar), so the
persisted user row stays the words the user typed. Desktop Workbench context uses the
request's volatile system tail, preserving the frozen system prefix.
"""
from contextlib import contextmanager
from contextvars import ContextVar
import re

from oria_core_state_runtime import RuntimeStoreError

SURFACES = frozenset({'hud', 'voice-live'})
_VOICE_CONTEXT_LIMIT = 6000
_WORKBENCH_CONTEXT_LIMIT = 2400
_VOICE_FIELDS = ('surface', 'voice_context', 'interrupted', 'voice_turn')
_SUBMIT_FIELDS = (*_VOICE_FIELDS, 'oria_input_digest', 'oria_workbench_context', 'oria_rpe_stdio', 'oria_strict_log_limit')
_surface_turn = ContextVar('surface_turn', default=None)


def submit_surface_fields(params):
    """The raw per-turn surface fields of a ``prompt.submit`` request, forwarded to admission."""
    return {key: params[key] for key in _SUBMIT_FIELDS if key in params}


def admit_surface(params):
    """Wire ``surface`` / ``voice_context`` / ``interrupted`` / ``voice_turn`` -> committed ``surface_v1``
    (``{}`` when absent). ``voice_turn`` marks a spoken voice-mode turn: it runs on ``auxiliary.voice_chat``."""
    surface, context, interrupted, voice_turn = (params.get(key) for key in _VOICE_FIELDS)
    workbench = params.get('oria_workbench_context')
    if surface is not None and surface not in SURFACES:
        raise RuntimeStoreError('invalid_params')
    # The spoken transcript only makes sense for a live-voice delegation; anywhere else it is
    # a client smuggling model input past the persisted row.
    if context is not None and (surface != 'voice-live' or not isinstance(context, str)):
        raise RuntimeStoreError('invalid_params')
    if any(flag is not None and type(flag) is not bool for flag in (interrupted, voice_turn)):
        raise RuntimeStoreError('invalid_params')
    if workbench is not None and (
        not isinstance(workbench, str) or len(workbench) > _WORKBENCH_CONTEXT_LIMIT
        or surface is not None or voice_turn
    ):
        raise RuntimeStoreError('invalid_params')
    committed = {}
    digest = params.get('oria_input_digest')
    if digest is not None:
        if not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
            raise RuntimeStoreError('invalid_params', field='oria_input_digest')
        committed['oria_input_digest'] = digest
    limit = params.get('oria_strict_log_limit')
    if limit is not None:
        if type(limit) is not int or limit != 4000 or surface or voice_turn:
            raise RuntimeStoreError('invalid_params', field='oria_strict_log_limit')
        committed['oria_strict_log_limit'] = limit
    if surface:
        committed['surface'] = surface
    if context:
        committed['voice_context'] = context[:_VOICE_CONTEXT_LIMIT]
    if interrupted:
        committed['interrupted'] = True
    if voice_turn:
        committed['voice_turn'] = True
    if params.get('oria_rpe_stdio') is not None:
        from gateway.session_oria_rpe import validate_rpe_stdio
        committed['oria_rpe_stdio'] = validate_rpe_stdio(params['oria_rpe_stdio'])
    if workbench:
        committed['oria_workbench_context'] = workbench
    return {'surface_v1': committed} if committed else {}


def restore_surface(committed):
    """A committed ``surface_v1`` arriving across a process boundary (managed worker), re-checked by
    the admission validator: only an object admission itself could have committed is accepted."""
    if (not isinstance(committed, dict) or not committed or set(committed) - set(_SUBMIT_FIELDS)
            or admit_surface(committed).get('surface_v1', {}) != committed):
        raise RuntimeStoreError('invalid_params')
    return committed


def _hud_note(committed, valid_tool_names):
    from agent.prompt_builder import hud_surface_note
    return hud_surface_note(valid_tool_names)


def _voice_live_note(committed, valid_tool_names):
    from tools.voice_live import voice_live_turn_note
    return voice_live_turn_note(committed.get('voice_context') or '')


_SURFACE_NOTES = {'hud': _hud_note, 'voice-live': _voice_live_note}


def surface_note(committed, valid_tool_names=None, *, deferred=()):
    """The model-bound note for a committed surface (``""`` for the plain app window): barge-in
    first, then the HUD read-the-window-below prior or the spoken-delegation contract."""
    notes = []
    if committed.get('interrupted'):
        from tools.tts_streaming import SPEECH_INTERRUPTED_NOTE
        notes.append(SPEECH_INTERRUPTED_NOTE)
    render = _SURFACE_NOTES.get(committed.get('surface'))
    if render is not None:
        notes.append(render(committed, valid_tool_names))
    if 'oria_strict_log_limit' in committed:
        notes.append('Engineering mode is active. Use read_file before editing each existing file in this turn. '
                     'Use file tools for edits. Long terminal logs are saved separately.')
    if 'oria_rpe_stdio' in committed:
        from gateway.session_oria_rpe import rpe_rule_note
        notes.append(rpe_rule_note(committed['oria_rpe_stdio'], valid_tool_names, deferred))
    return '\n\n'.join(note for note in notes if note)


@contextmanager
def surface_turn_scope(committed):
    from gateway.session_oria_engineering import engineering_scope
    token = _surface_turn.set(committed)
    try:
        with engineering_scope((committed or {}).get('oria_strict_log_limit')):
            yield
    finally:
        _surface_turn.reset(token)


def surface_rpe_stdio():
    return (_surface_turn.get() or {}).get('oria_rpe_stdio')


def surface_voice_turn():
    """Whether the executing admission is a spoken voice turn (``auxiliary.voice_chat`` route)."""
    return bool((_surface_turn.get() or {}).get('voice_turn'))


def surface_turn_note(agent):
    """The executing admission's surface note, gated on the tools this agent actually has."""
    committed = _surface_turn.get()
    if not committed:
        return ''
    direct = getattr(agent, 'valid_tool_names', None) or set()
    deferred = ()
    if 'oria_rpe_stdio' in committed and 'tool_call' in direct:
        from agent.tool_executor import _tool_search_scoped_names
        deferred = _tool_search_scoped_names(agent)
    return surface_note(committed, direct, deferred=deferred)


def arm_surface_turn(agent, notes=(), voice_turn=False):
    """Project the executing admission's surface onto the agent's one-turn inputs, the same way in
    process and in a managed worker: the ``auxiliary.voice_chat`` marker and the must-deliver notes
    that ride the current user message. Workbench context is held separately for request assembly.
    Assign unconditionally so a reused agent never replays a stale note or route."""
    agent._voice_turn_pending = bool(voice_turn) or surface_voice_turn()
    agent._gateway_turn_context_notes = '\n\n'.join(
        note for note in (*notes, surface_turn_note(agent)) if note)
    agent._oria_workbench_context = (_surface_turn.get() or {}).get('oria_workbench_context', '')
