"""Remote repository writes need a person: refused in unattended deny contexts, allowed otherwise (#60056)."""

import pytest

import tools.approval as approval_mod
from tools import approval_context
from tools.approval_remote_vcs import (
    GH_API_WRITE_DESCRIPTION, GH_PR_MERGE_DESCRIPTION, GH_RELEASE_DESCRIPTION, GH_RELEASE_EDIT_DESCRIPTION,
    GIT_PUSH_ALL_DESCRIPTION, GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION, detect_remote_writes,
)

SESSION = "test-remote-vcs"


@pytest.mark.parametrize("command, expected", [
    ("gh pr merge 12 --squash", [GH_PR_MERGE_DESCRIPTION]),
    ("gh -R o/r pr merge 12", [GH_PR_MERGE_DESCRIPTION]),
    ("gh release create v1.0", [GH_RELEASE_DESCRIPTION]),
    ("gh release delete v1.0", [GH_RELEASE_DESCRIPTION]),
    ("gh release edit v1.0 --draft=false", [GH_RELEASE_EDIT_DESCRIPTION]),
    ("gh api -X POST repos/o/r/issues", [GH_API_WRITE_DESCRIPTION]),
    ("gh api repos/o/r/issues -f title=x", [GH_API_WRITE_DESCRIPTION]),
    ("gh api graphql -f query='mutation { x }'", [GH_API_WRITE_DESCRIPTION]),
    ("git push origin main", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("git push origin HEAD:master", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("git push origin +main", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("git push origin refs/heads/main", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("git -C /repo push origin main", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("git push --all", [GIT_PUSH_ALL_DESCRIPTION]),
    ("git push --mirror origin", [GIT_PUSH_ALL_DESCRIPTION]),
    ("echo ok && git push origin main", [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("timeout 5 gh pr merge 1", [GH_PR_MERGE_DESCRIPTION]),
    ('sh -c "git push origin main"', [GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
    ("gh pr merge 1 && git push origin main", [GH_PR_MERGE_DESCRIPTION, GIT_PUSH_DEFAULT_BRANCH_DESCRIPTION]),
])
def test_detects_remote_writes(command, expected):
    assert detect_remote_writes(command) == expected


@pytest.mark.parametrize("command", [
    "ls", "gh pr view 12", "gh pr list", "gh api -X GET repos/o/r", "gh api repos/o/r/issues",
    "git push origin feature-branch", "git push origin feature-main", "git push origin main-fix",
    "git push --dry-run origin main", "git push -n origin main", "git push -o main origin feature",
    "git push main feature-x", "git log main", "git status",
])
def test_ordinary_commands_are_not_remote_writes(command):
    assert detect_remote_writes(command) == []


@pytest.fixture
def gate(monkeypatch):
    approval_mod._permanent_approved.clear()
    monkeypatch.setattr(approval_mod, "_YOLO_MODE_FROZEN", False)
    monkeypatch.setattr(approval_context, "_get_approval_mode", lambda: "manual")
    for var in ("ORIA_CORE_CRON_SESSION", "ORIA_CORE_GATEWAY_SESSION", "ORIA_CORE_INTERACTIVE", "ORIA_CORE_EXEC_ASK",
                "ORIA_CORE_SINGLE_QUERY_SESSION", "ORIA_CORE_KANBAN_TASK", "ORIA_CORE_SESSION_PLATFORM"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("ORIA_CORE_SESSION_KEY", SESSION)
    monkeypatch.setattr(approval_context, "_get_cron_approval_mode", lambda: "deny")
    monkeypatch.setattr(approval_context, "_get_unattended_approval_mode", lambda: "deny")
    monkeypatch.setattr(approval_context, "_get_single_query_approval_mode", lambda: "deny")
    yield monkeypatch
    approval_mod._permanent_approved.clear()


def _check(command):
    return approval_mod.check_all_command_guards(command, "local")


def test_cron_deny_refuses_merge_and_default_branch_push(gate):
    gate.setenv("ORIA_CORE_CRON_SESSION", "1")
    for command in ("gh pr merge 3", "git push origin main", "gh api -X DELETE repos/o/r/git/refs/heads/x"):
        result = _check(command)
        assert result["approved"] is False and "approvals.cron_mode" in result["message"], command
    assert _check("git push origin feature-branch")["approved"] is True
    assert _check("gh pr view 3")["approved"] is True


def test_cron_approve_mode_allows_remote_writes(gate):
    gate.setenv("ORIA_CORE_CRON_SESSION", "1")
    gate.setattr(approval_context, "_get_cron_approval_mode", lambda: "approve")
    assert _check("gh pr merge 3")["approved"] is True


def test_unattended_platform_deny_refuses_remote_writes(gate):
    gate.setenv("ORIA_CORE_SESSION_PLATFORM", "webhook")
    result = _check("gh release create v2")
    assert result["approved"] is False and "approvals.unattended_mode" in result["message"]


def test_kanban_worker_is_refused_but_a_persons_own_q_is_not(gate):
    gate.setenv("ORIA_CORE_SINGLE_QUERY_SESSION", "1")
    assert _check("git push origin main")["approved"] is True  # a person's own -q runs it as before
    gate.setenv("ORIA_CORE_KANBAN_TASK", "t_abc123")
    result = _check("git push origin main")
    assert result["approved"] is False and "approvals.single_query_mode" in result["message"]
    assert _check("git push origin feature-x")["approved"] is True


def test_allowlisting_one_description_does_not_cover_another(gate):
    gate.setenv("ORIA_CORE_CRON_SESSION", "1")
    approval_mod.approve_permanent(GH_PR_MERGE_DESCRIPTION)
    assert _check("gh pr merge 3")["approved"] is True
    assert _check("gh pr merge 3 && git push origin main")["approved"] is False


def test_attended_session_is_not_affected(gate):
    # No unattended marker: nothing here asks for a card either (not interactive, no gateway) -> allowed as before.
    assert _check("gh pr merge 3")["approved"] is True
