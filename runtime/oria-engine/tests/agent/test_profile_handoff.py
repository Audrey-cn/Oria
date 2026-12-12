"""Structured, bounded package generation for cross-Profile handoffs."""

import json
from types import SimpleNamespace

import pytest

from agent.profile_handoff import (
    ProfileHandoffPackageError,
    generate_profile_handoff_package,
    profile_handoff_package_hash,
)


def _snapshot(*, messages=None, **overrides):
    value = {
        "title": "Claims review",
        "workspace": "/workspace/claims",
        "messages": messages or [],
        "revision": "b" * 64,
    }
    value.update(overrides)
    return value


def _valid_summary(**overrides):
    value = {
        "objective": "Review compliance",
        "original_request": "Validate the claims",
        "facts": ["Consent is required"],
        "decisions": ["Use explicit consent"],
        "completed": [],
        "remaining": ["Review copy"],
        "risks": ["Regulatory mismatch"],
    }
    value.update(overrides)
    return value


def test_generate_profile_handoff_package_is_structured_and_bounded():
    package = generate_profile_handoff_package(
        snapshot=_snapshot(
            messages=[
                {"role": "user", "content": "secret transcript sentence"},
                {"role": "assistant", "content": "decision: require consent"},
            ]
        ),
        goal="Review compliance",
        attachment_refs=[
            {"id": "sha256:" + "a" * 64, "filename": "claims.pdf"}
        ],
        llm_call=lambda **_: json.dumps(_valid_summary()),
    )

    assert package["schema_version"] == 1
    assert package["attachments"] == [
        {"id": "sha256:" + "a" * 64, "filename": "claims.pdf"}
    ]
    assert package["workspace"] == "/workspace/claims"
    assert "secret transcript sentence" not in json.dumps(package)
    assert profile_handoff_package_hash(package) == profile_handoff_package_hash(
        dict(reversed(list(package.items())))
    )


@pytest.mark.parametrize(
    "answer",
    [
        "not json",
        json.dumps({**_valid_summary(), "transcript": "not allowed"}),
        json.dumps(_valid_summary(facts=["x"] * 65)),
        json.dumps(_valid_summary(objective="x" * 4001)),
    ],
)
def test_generate_profile_handoff_package_rejects_untrusted_model_shapes(answer):
    with pytest.raises(ProfileHandoffPackageError):
        generate_profile_handoff_package(
            snapshot=_snapshot(),
            goal="Review compliance",
            attachment_refs=[],
            llm_call=lambda **_: answer,
        )


def test_generate_profile_handoff_package_has_deterministic_bounded_fallback():
    snapshot = _snapshot(
        messages=[
            {"role": "user", "content": "old request that must not be copied"},
            {"role": "assistant", "content": "old response that must not be copied"},
            {"role": "user", "content": "Please verify the latest copy."},
        ]
    )

    first = generate_profile_handoff_package(
        snapshot=snapshot,
        goal="Review compliance",
        attachment_refs=[],
        llm_call=lambda **_: "malformed",
        fallback_on_error=True,
    )
    second = generate_profile_handoff_package(
        snapshot=snapshot,
        goal="Review compliance",
        attachment_refs=[],
        llm_call=lambda **_: "malformed",
        fallback_on_error=True,
    )

    assert first == second
    assert first["objective"] == "Review compliance"
    assert first["original_request"] == "Please verify the latest copy."
    assert "old response that must not be copied" not in json.dumps(first)


def test_generate_profile_handoff_package_projects_only_approved_snapshot_fields():
    captured = {}

    def llm_call(**kwargs):
        captured.update(kwargs)
        return json.dumps(_valid_summary())

    generate_profile_handoff_package(
        snapshot=_snapshot(
            messages=[
                {
                    "row_id": 9,
                    "role": "user",
                    "content": "Review this claim",
                    "timestamp": 12.5,
                    "private_memory": "SENTINEL_PRIVATE_MEMORY",
                    "tool_config": "SENTINEL_TOOL_CONFIG",
                },
                {
                    "row_id": 10,
                    "role": "assistant",
                    "content": "SENTINEL_HIDDEN_MODEL_CONTEXT",
                    "timestamp": 13.0,
                    "display_kind": "hidden",
                },
            ],
            private_memory="SENTINEL_OUTER_MEMORY",
            enabled_tools=["SENTINEL_OUTER_TOOL"],
            credentials="SENTINEL_CREDENTIAL",
        ),
        goal="Review compliance",
        attachment_refs=[],
        llm_call=llm_call,
    )

    request = json.dumps(captured)
    assert "Review this claim" in request
    assert "SENTINEL" not in request
    assert "private_memory" not in request
    assert "tool_config" not in request
    assert "SENTINEL_HIDDEN_MODEL_CONTEXT" not in request


def test_generate_profile_handoff_package_uses_one_stateless_oneshot(monkeypatch):
    calls = []

    def fake_call_llm(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=json.dumps(_valid_summary()),
                        reasoning=None,
                        reasoning_content=None,
                        reasoning_details=None,
                    )
                )
            ]
        )

    monkeypatch.setattr("agent.oneshot.call_llm", fake_call_llm)

    package = generate_profile_handoff_package(
        snapshot=_snapshot(
            messages=[{"role": "user", "content": "Review this claim"}]
        ),
        goal="Review compliance",
        attachment_refs=[],
    )

    assert package["objective"] == "Review compliance"
    assert len(calls) == 1
    assert calls[0]["task"] == "profile_handoff"
    assert calls[0]["main_runtime"] is None
    assert [message["role"] for message in calls[0]["messages"]] == [
        "system",
        "user",
    ]
    assert "tools" not in calls[0]
