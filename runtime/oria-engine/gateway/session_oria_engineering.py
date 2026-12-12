"""Engineering controls shared only by tool workers of one admitted turn."""
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import replace

_engineering = ContextVar("oria_engineering", default=None)


@contextmanager
def engineering_scope(limit):
    # copy_context shares the read set within this turn. Never reuse it by session id.
    token = _engineering.set((limit, set()) if limit else None)
    try:
        yield
    finally:
        _engineering.reset(token)


def needs_read(task_id, resolved):
    scope = _engineering.get()
    return scope is not None and (task_id, str(resolved)) not in scope[1]


def note_read(task_id, resolved):
    scope = _engineering.get()
    if scope is not None:
        scope[1].add((task_id, str(resolved)))


def check_edit(task_id, targets):
    """Called under the normal file locks, in addition to stale/partial read guards."""
    if _engineering.get() is None:
        return None
    from tools.file_tools_write_guards import _target_regular_file_state

    for path, resolved in targets.items():
        if needs_read(task_id, resolved):
            state = _target_regular_file_state(path, task_id)
            if state != "absent":
                return f"Engineering mode: use read_file on {path!r} in this turn before editing it."
    return None


def tool_budget(name, budget):
    scope = _engineering.get()
    if scope is None or name not in ("terminal", "execute_code", "process_manage", "process"):
        return budget
    from tools.budget_config import DEFAULT_BUDGET

    budget = budget or DEFAULT_BUDGET
    limit = min(scope[0], budget.resolve_threshold(name))
    return replace(budget, tool_overrides={**budget.tool_overrides, name: limit},
                   preview_size=min(budget.preview_size, limit // 2))
