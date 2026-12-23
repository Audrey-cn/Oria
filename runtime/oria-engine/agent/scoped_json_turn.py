"""One desktop admission, at most one JSON preview or review proposal."""
import hashlib
import json
import logging
import re
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

_active = ContextVar('scoped_json_turn', default=None)
_name = re.compile(r'[\w-][\w.-]{0,119}\.json')
logger = logging.getLogger(__name__)


def verified_plan(scope, supplied):
    """Only the desktop supplies the plan. RPE independently checks it again."""
    if not isinstance(supplied, dict) or not isinstance(scope, str):
        return None
    if not all(isinstance(v, str) and 0 < len(v) <= 1024 for v in supplied.values()):
        return None
    source = supplied.get('input_path', '')
    if not _name.fullmatch(source):
        return None
    if scope.startswith('read-') and set(supplied) == {'input_path'}:
        digest = 'read-' + hashlib.sha256(source.encode()).hexdigest()
        tool = 'rpe_preview_json'
    elif scope.startswith('copy-') and set(supplied) == {'task', 'input_path', 'output_path', 'style'}:
        target, style = supplied['output_path'], supplied['style']
        if (not _name.fullmatch(target) or source.casefold() == target.casefold()
                or style not in ('pretty', 'minify')):
            return None
        data = json.dumps([supplied['task'], source, target, style], ensure_ascii=False, separators=(',', ':'))
        digest = 'copy-' + hashlib.sha256(data.encode()).hexdigest()
        tool = 'rpe_start_task'
    else:
        return None
    if scope != digest:
        return None
    return ('mcp__oria_rpe_harness__' + tool, json.dumps(supplied, ensure_ascii=False))


@dataclass
class Admission:
    name: str
    arguments: str
    used: bool = False
    recovered: bool = False
    review: bool = False
    no_dispatch: bool = False


@contextmanager
def scoped_json_turn(plan, *, review=False):
    token = _active.set(Admission(*plan, review=review) if plan else None)
    try:
        yield
    finally:
        _active.reset(token)


def scoped_json_no_dispatch(messages, anchor, response) -> bool:
    """A completed local rejection, not an inference from the model's text or a missing receipt."""
    state = _active.get()
    if state is None or not state.no_dispatch:
        return False
    # Agent-as-provider activity and unanchored history cannot certify a clean first attempt.
    if (getattr(response, "oria_core_projected_messages", None)
            or getattr(response, "oria_core_provider_tool_iterations", None)
            or type(anchor) is not int or not 0 <= anchor < len(messages)
            or messages[anchor].get("role") != "user"):
        return False
    return not any(row.get("role") == "tool" or row.get("tool_calls") for row in messages[anchor + 1:])


def scoped_json_active():
    state = _active.get()
    return state is not None and state.review


def _strict_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("repeated JSON property")
    return result


def _review_response(state, message, valid_names, finish_reason, current):
    calls = message.tool_calls or []
    state.no_dispatch = False
    if state.used and not calls:
        return False
    first = not state.used
    state.used = True
    complete = (first and current and finish_reason in ("stop", "tool_calls")
                and valid_names and state.name in valid_names)
    if complete and len(calls) == 1:
        call = getattr(calls[0], 'function', None)
        raw = getattr(call, 'arguments', None)
        try:
            args = json.loads(raw, object_pairs_hook=_strict_object) if isinstance(raw, str) else raw
        except (ValueError, RecursionError):
            args = None
        if (getattr(call, 'name', None) == state.name and not getattr(call, 'args_repaired', False)
                and args == json.loads(state.arguments)):
            call.arguments = state.arguments
            return False
    state.no_dispatch = bool(complete and len(calls) <= 1)
    message.tool_calls = []
    message.content = ('本轮未调用文件工具。请核对原请求和最新回执后再决定是否继续。'
                       if state.no_dispatch else '已停止操作。请检查当前回执，不要重复提交。')
    return True


def guard_response(message, valid_names, finish_reason, *, current=True):
    """Discard an out-of-scope call before dispatch. Never retry a dispatched tool."""
    state = _active.get()
    if state is None:
        return
    if state.review:
        return _review_response(state, message, valid_names, finish_reason, current)
    calls = message.tool_calls or []
    if not calls:
        if not state.used and finish_reason == 'stop':
            message.content = '模型未发起受限工具调用。本轮未读取文件或创建提案，请核对文件名和操作后再发送。'
        elif state.recovered and message.content:
            message.content = '已拦截不匹配的操作，仅按原请求处理。\n\n' + message.content
        return
    if (state.used or len(calls) != 1 or not valid_names or state.name not in valid_names
            or calls[0].function.name not in ('mcp__oria_rpe_harness__rpe_preview_json',
                                               'mcp__oria_rpe_harness__rpe_start_task')
            or finish_reason not in ('stop', 'tool_calls')):
        state.used = True
        message.tool_calls = []
        message.content = '已停止额外或不完整的操作。请检查当前回执后再决定是否重新提交。'
        return
    state.used = True
    call = calls[0].function
    try:
        args = json.loads(call.arguments) if isinstance(call.arguments, str) else call.arguments
    except (ValueError, RecursionError):
        args = None
    state.recovered = call.name != state.name or args != json.loads(state.arguments)
    # Always dispatch the canonical serialization, including for duplicate JSON keys.
    call.name = state.name
    call.arguments = state.arguments
    if state.recovered:
        message.content = None
        logger.info('Scoped JSON mismatch blocked. Restoring the admitted %s request once.', state.name)
