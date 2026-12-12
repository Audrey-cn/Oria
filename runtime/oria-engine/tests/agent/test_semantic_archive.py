import json
from copy import deepcopy
from types import SimpleNamespace

import pytest

from agent.semantic_archive import (
    REQUIRED_SEMANTIC_ARCHIVE_SECTIONS,
    generate_semantic_archive,
    render_semantic_archive,
    validate_semantic_archive,
)


def _snapshot(*, repeated_messages: int = 0):
    messages = [
        {
            "id": 1,
            "session_id": "root",
            "role": "user",
            "content": "Build a safe archive flow",
            "timestamp": 100.0,
            "tool_calls": None,
        },
        {
            "id": 2,
            "session_id": "tip",
            "role": "assistant",
            "content": "Archive remains Hermes-owned",
            "timestamp": 200.0,
            "tool_calls": None,
        },
        {
            "id": 3,
            "session_id": "delegate",
            "role": "assistant",
            "content": "Child verified the schema",
            "timestamp": 300.0,
            "tool_calls": None,
        },
    ]
    for index in range(repeated_messages):
        messages.append(
            {
                "id": index + 4,
                "session_id": "tip",
                "role": "user" if index % 2 == 0 else "assistant",
                "content": f"Long source segment {index}: " + ("context " * 80),
                "timestamp": 400.0 + index,
                "tool_calls": None,
            }
        )
    return {
        "logical_session_id": "root",
        "source_session_ids": ["root", "tip", "delegate"],
        "source_message_count": len(messages),
        "source_digest": "a" * 64,
        "sessions": [
            {
                "id": "root",
                "source": "cli",
                "title": "Semantic archive",
                "parent_session_id": None,
                "started_at": 90.0,
                "ended_at": 150.0,
                "end_reason": "compression",
                "cwd": "/workspace",
                "git_branch": "codex/archive",
                "git_repo_root": "/workspace",
            },
            {
                "id": "tip",
                "source": "cli",
                "title": None,
                "parent_session_id": "root",
                "started_at": 160.0,
                "ended_at": None,
                "end_reason": None,
                "cwd": "/workspace",
                "git_branch": "codex/archive",
                "git_repo_root": "/workspace",
            },
            {
                "id": "delegate",
                "source": "delegation",
                "title": None,
                "parent_session_id": "tip",
                "started_at": 250.0,
                "ended_at": 320.0,
                "end_reason": "completed",
                "cwd": "/workspace",
                "git_branch": "codex/archive",
                "git_repo_root": "/workspace",
            },
        ],
        "messages": messages,
    }


def _payload(*, message_count: int = 3, overview: str = "Archive overview"):
    return {
        "schema_version": 1,
        "overview": overview,
        "current_state": "The storage contract is ready.",
        "facts_and_constraints": ["Hermes owns durable state."],
        "decisions": [
            {"decision": "Use semantic archives", "rationale": "Useful continuity"}
        ],
        "completed_actions": ["Added the state schema."],
        "artifacts": [
            {"kind": "file", "value": "oria_core_state_semantic_archive.py"}
        ],
        "technical_details": [
            {"name": "retention_seconds", "value": 2_592_000, "unit": "seconds"}
        ],
        "subagent_results": [
            {"session_id": "delegate", "result": "Schema verified."}
        ],
        "unresolved_work": ["Connect the Gateway."],
        "timeline": [
            {"at": 100.0, "event": "The user requested an archive."}
        ],
        "coverage": {
            "source_session_ids": ["root", "tip", "delegate"],
            "source_message_count": message_count,
            "sections_generated": list(REQUIRED_SEMANTIC_ARCHIVE_SECTIONS),
            "omitted_material_warning": "Conversational phrasing was omitted.",
        },
    }


def _response(payload, *, prefix: str = ""):
    return SimpleNamespace(
        model="test-compression-model",
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(content=prefix + json.dumps(payload))
            )
        ],
    )


def test_valid_archive_is_redacted_and_rendered_deterministically():
    snapshot = _snapshot()
    payload = _payload(
        overview=(
            "<think>private reasoning</think> Archive overview with "
            "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"
        )
    )

    result = generate_semantic_archive(
        snapshot,
        llm_call=lambda **kwargs: _response(payload, prefix="<think>draft</think>\n"),
        generator_provider="test-provider",
    )

    assert result["content"]["schema_version"] == 1
    assert "private reasoning" not in result["searchable_text"]
    assert "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456" not in result["searchable_text"]
    assert result["searchable_text"] == render_semantic_archive(result["content"])
    assert result["generator_provider"] == "test-provider"
    assert result["generator_model"] == "test-compression-model"
    assert result["content"]["coverage"]["generator_provider"] == "test-provider"
    assert (
        result["content"]["coverage"]["generator_model"]
        == "test-compression-model"
    )
    assert result["diagnostics"]["source_message_count"] == 3
    assert result["diagnostics"]["chunk_count"] == 1


@pytest.mark.parametrize(
    "model_content, match",
    [
        ("", "empty"),
        ("not json", "JSON"),
        ('{"overview": "truncated"', "JSON"),
        (json.dumps({"overview": "missing sections"}), "missing"),
    ],
)
def test_invalid_model_output_is_rejected(model_content, match):
    response = SimpleNamespace(
        model="broken-model",
        choices=[SimpleNamespace(message=SimpleNamespace(content=model_content))],
    )

    with pytest.raises(ValueError, match=match):
        generate_semantic_archive(_snapshot(), llm_call=lambda **kwargs: response)


def test_coverage_mismatch_is_rejected():
    mismatched = _payload(message_count=2)

    with pytest.raises(ValueError, match="coverage"):
        generate_semantic_archive(
            _snapshot(), llm_call=lambda **kwargs: _response(mismatched)
        )


@pytest.mark.parametrize(
    "mutate, match",
    [
        (lambda payload: payload.update(overview="<think>only private</think>"), "sanitization"),
        (
            lambda payload: payload["coverage"].update(
                omitted_material_warning="<think>only private</think>"
            ),
            "sanitization",
        ),
        (
            lambda payload: payload.update(
                artifacts=[{"value": "<think>only private</think>"}]
            ),
            "empty sanitized",
        ),
    ],
)
def test_payload_is_revalidated_after_redaction(mutate, match):
    payload = _payload()
    mutate(payload)

    with pytest.raises(ValueError, match=match):
        validate_semantic_archive(payload, snapshot=_snapshot())


def test_rendered_archive_size_is_bounded_after_sanitization():
    payload = _payload(overview="x" * 300_000)

    with pytest.raises(ValueError, match="maximum rendered size"):
        validate_semantic_archive(payload, snapshot=_snapshot())


def test_long_sources_use_map_reduce_and_preserve_child_attribution():
    snapshot = _snapshot(repeated_messages=12)
    calls = []

    def fake_call(**kwargs):
        calls.append(kwargs)
        return _response(_payload(message_count=snapshot["source_message_count"]))

    result = generate_semantic_archive(
        snapshot,
        llm_call=fake_call,
        chunk_char_limit=2_000,
    )

    assert result["diagnostics"]["chunk_count"] > 1
    assert len(calls) == result["diagnostics"]["chunk_count"] + 1
    assert all(call["task"] == "compression" for call in calls)
    assert all("max_tokens" not in call for call in calls)
    assert result["content"]["subagent_results"] == [
        {"session_id": "delegate", "result": "Schema verified."}
    ]


def test_target_size_is_small_for_short_sources_and_bounded_for_large_sources():
    short_result = generate_semantic_archive(
        _snapshot(), llm_call=lambda **kwargs: _response(_payload())
    )
    large_snapshot = _snapshot(repeated_messages=100)
    large_result = generate_semantic_archive(
        large_snapshot,
        llm_call=lambda **kwargs: _response(
            _payload(message_count=large_snapshot["source_message_count"])
        ),
        chunk_char_limit=1_000_000,
    )

    assert short_result["diagnostics"]["target_tokens"] < 4_000
    assert 4_000 <= large_result["diagnostics"]["target_tokens"] <= 12_000


def test_validation_accepts_memory_independent_payload():
    payload = _payload()

    validated = validate_semantic_archive(payload, snapshot=_snapshot())

    assert validated["overview"] == "Archive overview"
    assert "memory" not in validated


def test_source_is_redacted_before_model_call_and_snapshot_is_not_mutated():
    snapshot = _snapshot()
    snapshot["messages"][0]["content"] += (
        " with sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"
    )
    original = deepcopy(snapshot)
    calls = []

    def fake_call(**kwargs):
        calls.append(kwargs)
        return _response(_payload())

    generate_semantic_archive(snapshot, llm_call=fake_call)

    prompt = calls[0]["messages"][1]["content"]
    assert "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456" not in prompt
    assert snapshot == original
