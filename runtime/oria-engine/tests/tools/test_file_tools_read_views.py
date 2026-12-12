"""Selected v0.23.5 read views and exhaustive-search contracts on the NewCC base."""

import json

import pytest

from tools import file_tools as ft
from tools.environments.local import LocalEnvironment
from tools.file_operations import ShellFileOperations
from tools.file_operations_common import SearchResult
from tools.file_tools_read_tracking import reset_file_dedup


@pytest.fixture
def ops(tmp_path, monkeypatch):
    env = LocalEnvironment(cwd=str(tmp_path), timeout=15)
    file_ops = ShellFileOperations(env, cwd=str(tmp_path))
    monkeypatch.setattr(ft, "_get_file_ops", lambda task: file_ops)
    reset_file_dedup("views")
    yield file_ops
    env.cleanup()


def read(path, **kwargs):
    return json.loads(ft.read_file_tool(str(path), task_id="views", **kwargs))


def search(path, **kwargs):
    return json.loads(ft.search_tool("needle", path=str(path), task_id="views", **kwargs))


def test_tail_keeps_real_line_numbers_and_limit(ops, tmp_path):
    log = tmp_path / "app.log"
    log.write_text("".join(f"line {i}\n" for i in range(1, 501)))
    assert read(log, offset=-3)["content"] == "498|line 498\n499|line 499\n500|line 500"
    assert read(log, offset=-12, limit=2)["content"] == "489|line 489\n490|line 490"
    assert read(log, offset=-900)["content"].startswith("1|line 1\n")


def test_tail_retries_rotation_and_refuses_repeated_growth(ops, tmp_path, monkeypatch):
    log = tmp_path / "app.log"
    log.write_text("a\nb\nc\n")
    original = ops.read_file
    calls = []

    def rotating(path, offset=1, limit=2000):
        calls.append(offset)
        if len(calls) == 2:
            log.write_text("new\n")
        return original(path, offset, limit)

    monkeypatch.setattr(ops, "read_file", rotating)
    assert read(log, offset=-1)["content"] == "1|new"
    reset_file_dedup("views")
    calls.clear()
    log.write_text("a\nb\nc\n")

    def growing(path, offset=1, limit=2000):
        calls.append(offset)
        if len(calls) in (2, 3):
            with log.open("a") as stream:
                stream.write("grow\n")
        return original(path, offset, limit)

    monkeypatch.setattr(ops, "read_file", growing)
    assert "File changed during tail read" in read(log, offset=-1)["error"]
    assert len(calls) == 3


def test_tail_of_extracted_notebook(ops, tmp_path):
    notebook = tmp_path / "example.ipynb"
    notebook.write_text(json.dumps({"cells": [{"cell_type": "code", "source": ["alpha\n", "omega\n"], "outputs": []}], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}))
    result = read(notebook, offset=-1)
    assert result["extracted_document"]
    assert result["content"] == f"{result['total_lines']}|omega"


def test_directory_listing_orders_dirs_and_caps_whole_rows(ops, tmp_path, monkeypatch):
    root = tmp_path / "project"
    (root / "sub").mkdir(parents=True)
    (root / "data.json").write_text("{}\n")
    result = read(root)
    assert result["is_directory"] and result["total_entries"] == 2
    rows = result["content"].splitlines()[1:]
    assert rows[0].endswith("sub/")
    assert rows[1].split()[0] == "3" and rows[1].endswith("data.json")
    for i in range(510):
        (root / f"f{i:04d}").touch()
    capped = read(root)
    assert capped["truncated"] and len(capped["content"].splitlines()) == 501
    monkeypatch.setattr(ft, "_get_max_read_chars", lambda: 1000)
    budgeted = read(root)
    assert budgeted["truncated"] and len(budgeted["content"]) <= 1000
    assert f"Showing {len(budgeted['content'].splitlines()) - 1} of 512 entries" in budgeted["hint"]


@pytest.mark.platforms("posix")
def test_directory_listing_shows_symlink_targets(ops, tmp_path):
    root = tmp_path / "project"
    root.mkdir()
    (root / "target.txt").write_text("hello\n")
    (root / "link").symlink_to("target.txt")
    result = read(root)
    assert result["is_directory"] and result["total_entries"] == 2
    assert any(row.endswith("link -> target.txt") for row in result["content"].splitlines())


def test_directory_listing_preserves_newcc_policy(ops, tmp_path, monkeypatch):
    monkeypatch.setattr(ft, "_execution_policy_read_error", lambda path, task: "outside workspace")
    assert read(tmp_path)["error"] == "outside workspace"


def test_directory_denylist_precedes_listing(ops, tmp_path, monkeypatch):
    monkeypatch.setattr(ft, "get_read_block_error", lambda path: "protected directory")
    assert read(tmp_path)["error"] == "protected directory"


@pytest.mark.parametrize("mode", ["content", "files_only", "count"])
def test_complete_signal_only_for_an_exhaustive_first_page(ops, tmp_path, mode):
    for name in ("a.txt", "b.txt"):
        (tmp_path / name).write_text("needle\n")
    complete = search(tmp_path, output_mode=mode)
    assert complete["complete"].startswith("Complete:")
    assert "complete" not in search(tmp_path, output_mode=mode, limit=1)
    assert "complete" not in search(tmp_path, output_mode=mode, offset=1)


def test_complete_signal_names_hidden_matches(ops, tmp_path):
    (tmp_path / "visible.txt").write_text("needle\n")
    (tmp_path / ".hidden.txt").write_text("needle\n")
    result = search(tmp_path)
    assert "1 more file(s)" in result["complete"] and ".hidden.txt" in result["complete"]


def test_complete_signal_does_not_leak_blocked_hidden_paths(ops, tmp_path, monkeypatch):
    (tmp_path / "visible.txt").write_text("needle\n")
    (tmp_path / ".hidden.txt").write_text("needle\n")
    original = ft.get_read_block_error
    monkeypatch.setattr(ft, "get_read_block_error", lambda path: "secret" if path.endswith(".hidden.txt") else original(path))
    assert "complete" not in search(tmp_path)


def test_complete_signal_handles_an_unavailable_hidden_probe(ops, tmp_path, monkeypatch):
    (tmp_path / "a.txt").write_text("needle\n")
    monkeypatch.setattr(ops, "hidden_match_counts", lambda *args: None, raising=False)
    assert "were not verified" in search(tmp_path)["complete"]


def test_partial_warning_never_claims_complete(ops, tmp_path, monkeypatch):
    monkeypatch.setattr(ops, "search", lambda **kwargs: SearchResult(warning="permission denied"))
    assert "complete" not in search(tmp_path)


def test_unparsed_file_rows_never_claim_complete(ops, tmp_path, monkeypatch):
    # The old parser cannot distinguish an unmarked spaced file name from a banner.
    # Retain that parser in this selective port, but never call its partial output exhaustive.
    (tmp_path / "report with spaces.txt").write_text("needle\n")
    monkeypatch.chdir(tmp_path)
    result = search(".", output_mode="files_only")
    assert result.get("warning") and "complete" not in result


@pytest.mark.parametrize("hidden_probe_available", [True, False])
def test_mixed_unparsed_file_rows_never_claim_complete(ops, tmp_path, monkeypatch, hidden_probe_available):
    (tmp_path / "a.txt").write_text("needle\n")
    (tmp_path / "report with spaces.txt").write_text("needle\n")
    monkeypatch.chdir(tmp_path)
    if not hidden_probe_available:
        monkeypatch.setattr(ops, "hidden_match_counts", lambda *args: None)
    result = search(".", output_mode="files_only")
    assert "./a.txt" in result["files"]
    assert result.get("warning") and "complete" not in result
