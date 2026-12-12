"""Pure semantic conversation archive generation.

The generator deliberately has no database dependency.  Callers hand it an
immutable source snapshot and persist the validated result only after this
module returns successfully.
"""

from __future__ import annotations

import json
from typing import Any, Callable

from agent.agent_runtime_helpers import strip_think_blocks
from agent.context_compressor import _redact_compaction_text


SEMANTIC_ARCHIVE_SCHEMA_VERSION = 1
MAX_RENDERED_SEMANTIC_ARCHIVE_CHARS = 256_000

REQUIRED_SEMANTIC_ARCHIVE_SECTIONS = (
    "overview",
    "current_state",
    "facts_and_constraints",
    "decisions",
    "completed_actions",
    "artifacts",
    "technical_details",
    "subagent_results",
    "unresolved_work",
    "timeline",
)

_TEXT_SECTIONS = {"overview", "current_state"}
_SECTION_TITLES = {
    "overview": "Overview",
    "current_state": "Current state",
    "facts_and_constraints": "Facts and constraints",
    "decisions": "Decisions",
    "completed_actions": "Completed actions",
    "artifacts": "Artifacts",
    "technical_details": "Technical details",
    "subagent_results": "Subagent results",
    "unresolved_work": "Unresolved work",
    "timeline": "Timeline",
}


def _sanitize_value(value: Any) -> Any:
    if isinstance(value, str):
        return _redact_compaction_text(strip_think_blocks(None, value)).strip()
    if isinstance(value, list):
        return [_sanitize_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _sanitize_value(item) for key, item in value.items()}
    return value


def _snapshot_session_ids(snapshot: dict[str, Any]) -> list[str]:
    session_ids = snapshot.get("source_session_ids")
    if not isinstance(session_ids, list) or not all(
        isinstance(item, str) and item for item in session_ids
    ):
        raise ValueError("snapshot source_session_ids must be a non-empty list")
    return session_ids


def _has_meaningful_content(value: Any) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, list):
        return any(_has_meaningful_content(item) for item in value)
    if isinstance(value, dict):
        return any(_has_meaningful_content(item) for item in value.values())
    return value is not None


def validate_semantic_archive(
    payload: Any,
    *,
    snapshot: dict[str, Any],
    generator_provider: str | None = None,
    generator_model: str | None = None,
) -> dict[str, Any]:
    """Validate and sanitize a model-produced semantic archive payload."""
    if not isinstance(payload, dict):
        raise ValueError("semantic archive JSON must be an object")

    missing = [
        section for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS if section not in payload
    ]
    if "coverage" not in payload:
        missing.append("coverage")
    if missing:
        raise ValueError(
            "semantic archive is missing required sections: " + ", ".join(missing)
        )
    if payload.get("schema_version") != SEMANTIC_ARCHIVE_SCHEMA_VERSION:
        raise ValueError(
            "semantic archive schema_version must be "
            f"{SEMANTIC_ARCHIVE_SCHEMA_VERSION}"
        )

    for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS:
        value = payload[section]
        if section in _TEXT_SECTIONS:
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"semantic archive section {section} must be text")
        elif not isinstance(value, list):
            raise ValueError(f"semantic archive section {section} must be a list")
    for section in ("artifacts", "technical_details"):
        if any(not isinstance(item, dict) for item in payload[section]):
            raise ValueError(
                f"semantic archive section {section} must contain structured objects"
            )

    coverage = payload["coverage"]
    if not isinstance(coverage, dict):
        raise ValueError("semantic archive coverage must be an object")

    expected_session_ids = _snapshot_session_ids(snapshot)
    covered_session_ids = coverage.get("source_session_ids")
    expected_message_count = snapshot.get("source_message_count")
    covered_message_count = coverage.get("source_message_count")
    if covered_session_ids != expected_session_ids or covered_message_count != expected_message_count:
        raise ValueError("semantic archive coverage does not match the source snapshot")

    generated = coverage.get("sections_generated")
    if not isinstance(generated, list) or any(
        section not in generated for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS
    ):
        raise ValueError("semantic archive coverage is missing generated sections")
    warning = coverage.get("omitted_material_warning")
    if not isinstance(warning, str) or not warning.strip():
        raise ValueError("semantic archive coverage requires an omitted-material warning")

    sanitized = _sanitize_value(payload)
    for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS:
        value = sanitized[section]
        if section in _TEXT_SECTIONS and not value.strip():
            raise ValueError(
                f"semantic archive section {section} is empty after sanitization"
            )
        if isinstance(value, list) and any(
            not _has_meaningful_content(item) for item in value
        ):
            raise ValueError(
                f"semantic archive section {section} contains empty sanitized entries"
            )
    for section in ("artifacts", "technical_details"):
        if any(not _has_meaningful_content(item) for item in sanitized[section]):
            raise ValueError(
                f"semantic archive section {section} contains empty sanitized objects"
            )

    sanitized_coverage = sanitized["coverage"]
    sanitized_warning = sanitized_coverage.get("omitted_material_warning")
    if not isinstance(sanitized_warning, str) or not sanitized_warning.strip():
        raise ValueError(
            "semantic archive coverage warning is empty after sanitization"
        )

    source_ids = set(expected_session_ids)
    for result in sanitized["subagent_results"]:
        if not isinstance(result, dict):
            raise ValueError("semantic archive subagent results must be objects")
        session_id = result.get("session_id")
        if not isinstance(session_id, str) or session_id not in source_ids:
            raise ValueError("semantic archive subagent result has unknown session_id")

    provider_value = _sanitize_value(generator_provider) or sanitized_coverage.get(
        "generator_provider"
    )
    model_value = _sanitize_value(generator_model) or sanitized_coverage.get(
        "generator_model"
    )
    sanitized_coverage["generator_provider"] = (
        provider_value.strip()
        if isinstance(provider_value, str) and provider_value.strip()
        else "unknown"
    )
    sanitized_coverage["generator_model"] = (
        model_value.strip()
        if isinstance(model_value, str) and model_value.strip()
        else "unknown"
    )
    validated = {
        "schema_version": SEMANTIC_ARCHIVE_SCHEMA_VERSION,
        **{section: sanitized[section] for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS},
        "coverage": sanitized_coverage,
    }
    rendered = render_semantic_archive(validated)
    if len(rendered) > MAX_RENDERED_SEMANTIC_ARCHIVE_CHARS:
        raise ValueError("semantic archive exceeds the maximum rendered size")
    return validated


def _render_item(item: Any) -> str:
    if isinstance(item, str):
        return item
    return json.dumps(item, ensure_ascii=False, sort_keys=True, separators=(", ", ": "))


def render_semantic_archive(payload: dict[str, Any]) -> str:
    """Return the stable human/search projection for a validated payload."""
    lines = [f"Semantic conversation archive (schema {payload['schema_version']})"]
    for section in REQUIRED_SEMANTIC_ARCHIVE_SECTIONS:
        lines.extend(("", f"## {_SECTION_TITLES[section]}"))
        value = payload[section]
        if isinstance(value, str):
            lines.append(value)
        elif value:
            lines.extend(f"- {_render_item(item)}" for item in value)
        else:
            lines.append("- None recorded.")

    coverage = payload["coverage"]
    lines.extend(
        (
            "",
            "## Coverage",
            "- Sessions: " + ", ".join(coverage["source_session_ids"]),
            f"- Messages: {coverage['source_message_count']}",
            "- Generator provider: " + coverage["generator_provider"],
            "- Generator model: " + coverage["generator_model"],
            "- Omission note: " + coverage["omitted_material_warning"],
        )
    )
    return "\n".join(lines).strip()


def _response_content(response: Any) -> str:
    try:
        choices = response["choices"] if isinstance(response, dict) else response.choices
        choice = choices[0]
        message = choice["message"] if isinstance(choice, dict) else choice.message
        content = message.get("content") if isinstance(message, dict) else message.content
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ValueError("semantic archive model response is empty") from exc
    if not isinstance(content, str) or not content.strip():
        raise ValueError("semantic archive model response is empty")
    return strip_think_blocks(None, content).strip()


def _parse_response(response: Any) -> dict[str, Any]:
    text = _response_content(response)
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].lstrip().startswith("```"):
            lines.pop(0)
        if lines and lines[-1].strip() == "```":
            lines.pop()
        text = "\n".join(lines).strip()
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError("semantic archive model response is not valid JSON") from exc
    if not isinstance(payload, dict):
        raise ValueError("semantic archive model response JSON must be an object")
    return payload


def _response_model(response: Any) -> str | None:
    value = response.get("model") if isinstance(response, dict) else getattr(response, "model", None)
    return value if isinstance(value, str) and value else None


def _snapshot_records(snapshot: dict[str, Any]) -> list[str]:
    session_record = {
        "logical_session_id": snapshot.get("logical_session_id"),
        "source_session_ids": snapshot.get("source_session_ids"),
        "source_message_count": snapshot.get("source_message_count"),
        "source_digest": snapshot.get("source_digest"),
        "sessions": snapshot.get("sessions", []),
    }
    records = [json.dumps(session_record, ensure_ascii=False, sort_keys=True)]
    for message in snapshot.get("messages", []):
        records.append(json.dumps(message, ensure_ascii=False, sort_keys=True))
    return [_redact_compaction_text(record) for record in records]


def _chunk_records(records: list[str], limit: int) -> list[str]:
    limit = max(1_000, int(limit))
    chunks: list[str] = []
    current: list[str] = []
    current_size = 0
    for record in records:
        record_size = len(record) + 1
        if current and current_size + record_size > limit:
            chunks.append("\n".join(current))
            current = []
            current_size = 0
        current.append(record)
        current_size += record_size
    if current:
        chunks.append("\n".join(current))
    return chunks


def _target_tokens(snapshot: dict[str, Any], source_chars: int) -> int:
    message_count = int(snapshot.get("source_message_count") or 0)
    if message_count <= 10 and source_chars < 16_000:
        return max(1_200, min(3_500, source_chars // 4))
    return max(4_000, min(12_000, source_chars // 12))


def _schema_instruction(snapshot: dict[str, Any], target_tokens: int) -> str:
    coverage = {
        "source_session_ids": _snapshot_session_ids(snapshot),
        "source_message_count": snapshot.get("source_message_count"),
        "sections_generated": list(REQUIRED_SEMANTIC_ARCHIVE_SECTIONS),
        "omitted_material_warning": "Describe material intentionally omitted from the semantic archive.",
    }
    return (
        "Return JSON only. Create a faithful semantic conversation archive, not a transcript. "
        f"Use schema_version={SEMANTIC_ARCHIVE_SCHEMA_VERSION} and these required keys: "
        + ", ".join(REQUIRED_SEMANTIC_ARCHIVE_SECTIONS)
        + ". overview and current_state are strings; all other named sections are arrays. "
        "Attribute delegated work in subagent_results using the exact source session_id. "
        "Do not invent facts, actions, paths, outcomes, or unresolved work. "
        f"Aim for no more than about {target_tokens} tokens. Set coverage exactly to: "
        + json.dumps(coverage, ensure_ascii=False, sort_keys=True)
    )


def _call_generator(
    llm_call: Callable[..., Any],
    *,
    system_prompt: str,
    source: str,
    provider: str | None,
    model: str | None,
    main_runtime: dict[str, Any] | None,
) -> Any:
    kwargs: dict[str, Any] = {
        "task": "compression",
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": source},
        ],
        "temperature": 0.1,
    }
    if provider:
        kwargs["provider"] = provider
    if model:
        kwargs["model"] = model
    if main_runtime is not None:
        kwargs["main_runtime"] = main_runtime
    return llm_call(**kwargs)


def generate_semantic_archive(
    snapshot: dict[str, Any],
    *,
    llm_call: Callable[..., Any] | None = None,
    generator_provider: str | None = None,
    generator_model: str | None = None,
    main_runtime: dict[str, Any] | None = None,
    chunk_char_limit: int = 48_000,
) -> dict[str, Any]:
    """Generate a validated semantic archive without mutating source state."""
    _snapshot_session_ids(snapshot)
    records = _snapshot_records(snapshot)
    source_chars = sum(len(record) for record in records)
    target_tokens = _target_tokens(snapshot, source_chars)
    chunks = _chunk_records(records, chunk_char_limit)
    if not chunks:
        raise ValueError("semantic archive source snapshot is empty")

    if llm_call is None:
        from agent.auxiliary_client import call_llm

        llm_call = call_llm

    instruction = _schema_instruction(snapshot, target_tokens)
    responses: list[Any] = []
    partials: list[dict[str, Any]] = []
    if len(chunks) > 1:
        for index, chunk in enumerate(chunks, start=1):
            response = _call_generator(
                llm_call,
                system_prompt=(
                    instruction
                    + f" This is source chunk {index} of {len(chunks)}. Produce an interim archive "
                    "covering only evidence visible in this chunk while retaining the required full coverage metadata."
                ),
                source=chunk,
                provider=generator_provider,
                model=generator_model,
                main_runtime=main_runtime,
            )
            responses.append(response)
            partials.append(
                validate_semantic_archive(
                    _parse_response(response),
                    snapshot=snapshot,
                    generator_provider=generator_provider,
                    generator_model=generator_model or _response_model(response),
                )
            )

        final_response = _call_generator(
            llm_call,
            system_prompt=(
                instruction
                + " Merge the supplied interim archives into one deduplicated final archive. "
                "Resolve no conflicts by guessing; record genuine uncertainty in unresolved_work."
            ),
            source=json.dumps(partials, ensure_ascii=False, sort_keys=True),
            provider=generator_provider,
            model=generator_model,
            main_runtime=main_runtime,
        )
        responses.append(final_response)
    else:
        final_response = _call_generator(
            llm_call,
            system_prompt=instruction,
            source=chunks[0],
            provider=generator_provider,
            model=generator_model,
            main_runtime=main_runtime,
        )
        responses.append(final_response)

    response_model = _response_model(final_response)
    effective_provider = generator_provider or "unknown"
    effective_model = generator_model or response_model or "unknown"
    content = validate_semantic_archive(
        _parse_response(final_response),
        snapshot=snapshot,
        generator_provider=effective_provider,
        generator_model=effective_model,
    )
    return {
        "content": content,
        "searchable_text": render_semantic_archive(content),
        "generator_provider": effective_provider,
        "generator_model": effective_model,
        "diagnostics": {
            "source_session_count": len(snapshot["source_session_ids"]),
            "source_message_count": snapshot.get("source_message_count"),
            "source_chars": source_chars,
            "chunk_count": len(chunks),
            "target_tokens": target_tokens,
            "model_call_count": len(responses),
        },
    }
