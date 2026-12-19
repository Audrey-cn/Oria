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


@contextmanager
def scoped_json_turn(plan):
    token = _active.set(Admission(*plan) if plan else None)
    try:
        yield
    finally:
        _active.reset(token)


def guard_response(message, valid_names, finish_reason):
    """Discard an out-of-scope call before dispatch. Never retry a dispatched tool."""
    state = _active.get()
    if state is None:
        return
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
