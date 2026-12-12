"""Stateless, cancellable desktop prompt polishing using profile-owned model routes."""
from __future__ import annotations

import asyncio
import threading
import time

_rewrite_lock = threading.Lock()
_rewrites: dict[tuple[str, str], tuple[threading.Event, float]] = {}


def _routes(main, auxiliary):
    """The one-shot auxiliary route plus the active main route, in attempt order."""
    routes = []
    aux_model = str(auxiliary.get("model") or "").strip()
    if aux_model and aux_model.lower() != "auto":
        route = {key: auxiliary[key] for key in (
            "provider", "model", "base_url", "api_key", "key_env", "api_key_env", "api_mode"
        ) if auxiliary.get(key)}
        if str(route.get("provider") or "auto").lower() in ("auto", "main"):
            route["provider"] = "custom" if route.get("base_url") else main.get("provider")
            if not route.get("base_url"):
                for key in ("base_url", "api_key", "api_mode"):
                    if key == "api_key" and (route.get("key_env") or route.get("api_key_env")):
                        continue
                    if key not in route and main.get(key):
                        route[key] = main[key]
        routes.append(route)
    if main.get("provider") and main.get("model"):
        routes.append(dict(main))
    return routes


def _usable_route(route):
    provider = str(route.get("provider") or "").strip()
    model = str(route.get("model") or "").strip()
    return bool(provider and provider != "auto" and model and model.lower() != "auto")


def _context_notes(params):
    """Compact workspace context for the system prompt. Never the user draft."""
    def first(*keys):
        for key in keys:
            value = params.get(key)
            if value not in (None, "", []):
                return value
        return None

    notes = []
    workspace = first("workspace_name", "workspaceName")
    if workspace:
        notes.append(f"Workspace: {str(workspace)[:120]}")
    branch = first("git_branch", "gitBranch")
    if branch:
        notes.append(f"Git branch: {str(branch)[:120]}")
    bot = first("bot_role", "botRole")
    if bot:
        notes.append(f"Active Bot role: {str(bot)[:120]}")
    attachments = first("attachments")
    if isinstance(attachments, list):
        names = [str(name)[:120] for name in attachments if str(name).strip()][:8]
        if names:
            notes.append("Attachments: " + ", ".join(names))
    turns = first("recent_turns", "recentTurns")
    if isinstance(turns, list):
        lines = []
        for turn in turns[-2:]:
            if not isinstance(turn, dict):
                continue
            role = str(turn.get("role") or "").strip()[:32]
            summary = str(turn.get("summary") or "").strip()[:240]
            if summary:
                lines.append(f"- {role}: {summary}" if role else f"- {summary}")
        if lines:
            notes.append("Recent turns:\n" + "\n".join(lines))
    return "\n".join(notes)


async def generate_rewrite(text, language, main, auxiliary, call, extract, context=""):
    """Try exactly the configured one-shot auxiliary route and the active main route."""
    system = (
        "Polish or complete the user's prompt for an AI assistant. Preserve the user's intent, "
        "language and concrete details. Be concise. Do not answer the prompt, invent requirements, "
        "or add explanations, quotes or markdown fences. Return only the improved prompt. "
        f"The interface language is {language}."
    )
    if context:
        system += (
            "\n\nThe user's current context is for disambiguation only; use it to make the prompt "
            "precise, never mention it back to the user, and never change the draft's intent.\n"
            + context
        )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": text},
    ]
    for route in _routes(main, auxiliary):
        if not _usable_route(route):
            continue
        try:
            response = await call(route=route, messages=messages)
            suggestion = str(extract(response) or "").strip()
            if suggestion and suggestion != text.strip():
                return suggestion[:8000]
        except Exception:
            continue
    return None


def _complete_explicit(route_config, messages, cancel_event):
    from agent.auxiliary_client import (
        resolve_provider_client, _build_call_kwargs, _create_with_progress,
        _run_protected_sync_provider_call, aux_interrupt_protection, aux_progress_hook,
        _scoped_key_env, _validate_llm_response, AuxiliaryExplicitCancellation,
        _normalize_aux_provider, _resolve_custom_runtime, _normalize_resolved_model, _resolve_moa_aggregator,
    )

    def progress():
        if cancel_event.is_set():
            raise AuxiliaryExplicitCancellation()

    def perform(_budget):
        progress()
        route = dict(route_config)
        provider, model = route["provider"], route["model"]
        normalized_provider = _normalize_aux_provider(provider)
        if normalized_provider == "moa":
            provider, model = _resolve_moa_aggregator(model)
            if not provider or not model or _normalize_aux_provider(provider) == "moa":
                raise RuntimeError("Configured main aggregator is unavailable")
            # The virtual facade's endpoint/key do not belong to its concrete aggregator.
            route = {"provider": provider, "model": model}
            normalized_provider = _normalize_aux_provider(provider)
        if normalized_provider == "custom" and not route.get("base_url"):
            base, configured_key, mode = _resolve_custom_runtime()
            if not base:
                raise RuntimeError("Configured rewrite endpoint is unavailable")
            route["base_url"] = base
            if not any(route.get(key) for key in ("api_key", "key_env", "api_key_env")):
                route["api_key"] = configured_key
            route.setdefault("api_mode", mode)
        key = route.get("api_key")
        if not key and (route.get("key_env") or route.get("api_key_env")):
            key = _scoped_key_env(route.get("key_env") or route["api_key_env"])
        # A Nous welcome/guest route must not substitute an unconfigured account.
        if normalized_provider in ("nous", "nous-portal", "nousresearch") and not key:
            from agent.auxiliary_client import _resolve_nous_runtime_api
            runtime = _resolve_nous_runtime_api()
            from oria_core_cli.anon_auth import is_anonymous_request, route_is_welcome_host
            if not runtime or is_anonymous_request("nous", runtime[0]) or route_is_welcome_host(runtime[1]):
                raise RuntimeError("Configured Nous account is unavailable")
        client, actual_model = resolve_provider_client(
            provider, model=model, async_mode=False,
            explicit_base_url=route.get("base_url"), explicit_api_key=key,
            api_mode=route.get("api_mode"), main_runtime=route,
        )
        progress()
        if client is None or actual_model != _normalize_resolved_model(model, normalized_provider):
            raise RuntimeError("Configured rewrite model is unavailable")
        base = str(getattr(client, "base_url", route.get("base_url", "")) or "")
        if normalized_provider in ("nous", "nous-portal", "nousresearch"):
            from oria_core_cli.anon_auth import is_anonymous_request, route_is_welcome_host
            if is_anonymous_request("nous", getattr(client, "api_key", "")) or route_is_welcome_host(base):
                raise RuntimeError("Rewrite cannot discover a guest route")
        kwargs = _build_call_kwargs(provider, actual_model, messages, temperature=0.2,
                                    max_tokens=512, timeout=6.0, base_url=base)
        # Streaming lets the protected provider attempt observe cancellation during generation.
        progress()
        response = _create_with_progress(client, kwargs, force_stream=True)
        progress()
        return _validate_llm_response(response, provider=provider, base_url=base)

    # The existing helper copies thread-local cancellation into its attempt-owned daemon.
    # Its caller stops immediately; an SDK still negotiating obeys the bounded transport timeout.
    try:
        with aux_interrupt_protection(cancel_event=cancel_event), aux_progress_hook(progress):
            return _run_protected_sync_provider_call(perform, {"timeout": 6.0})
    except AuxiliaryExplicitCancellation:
        return None


def _rewrite_text(response):
    # Never expose reasoning-only provider output as a user's prompt.
    choices = response.get("choices", []) if isinstance(response, dict) else getattr(response, "choices", [])
    if not choices:
        return ""
    message = choices[0].get("message", {}) if isinstance(choices[0], dict) else getattr(choices[0], "message", None)
    content = message.get("content", "") if isinstance(message, dict) else getattr(message, "content", "")
    return content if isinstance(content, str) else ""


def cancel_rewrite(profile, request_id):
    key = (str(profile or ""), str(request_id))
    with _rewrite_lock:
        now = time.monotonic()
        for old_key, (_, created) in list(_rewrites.items()):
            if now - created > 30:
                _rewrites.pop(old_key, None)
        if len(_rewrites) >= 128 and key not in _rewrites:
            return
        event, _ = _rewrites.setdefault(key, (threading.Event(), now))
        event.set()


def _composer_cancel(rid, params):
    cancel_rewrite(params.get("profile"), params["request_id"])
    return _ok(rid, {"status": "cancelled"})


def rewrite_prompt(params, main):
    from agent.auxiliary_client import _get_auxiliary_task_config
    text = str(params.get("input") or "")
    if len(text.strip()) < 2:
        return {"suggestion": None, "error": "draft_too_short"}
    try:
        auxiliary = (
            {"provider": params["provider"], "model": params["model"]}
            if params.get("prefer_model") and params.get("provider") and params.get("model")
            else _get_auxiliary_task_config("oneshot")
        )
    except Exception:
        return {"suggestion": None, "error": "request_failed"}
    if not any(_usable_route(route) for route in _routes(main, auxiliary)):
        return {"suggestion": None, "error": "no_model"}
    key = (str(params.get("profile") or ""), str(params["request_id"]))
    with _rewrite_lock:
        now = time.monotonic()
        for old_key, (_, created) in list(_rewrites.items()):
            if now - created > 30:
                _rewrites.pop(old_key, None)
        if len(_rewrites) >= 128:
            return {"suggestion": None, "error": "busy"}
        event, _ = _rewrites.setdefault(key, (threading.Event(), now))
    cancelled = False
    try:
        if event.is_set():
            return {"suggestion": None}
        async def complete(**kwargs):
            return await asyncio.to_thread(_complete_explicit, kwargs["route"], kwargs["messages"], event)

        async def run():
            nonlocal cancelled
            task = asyncio.create_task(generate_rewrite(
                text, params.get("language", "en"), main,
                auxiliary, complete, _rewrite_text, _context_notes(params)))
            try:
                while not task.done():
                    if event.is_set():
                        cancelled = True
                        return None
                    await asyncio.wait({task}, timeout=0.05)
                if event.is_set():
                    cancelled = True
                    return None
                return task.result()
            finally:
                event.set()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        suggestion = asyncio.run(asyncio.wait_for(run(), timeout=14.0))
        if suggestion is not None:
            return {"suggestion": suggestion}
        if cancelled:
            return {"suggestion": None}
        return {"suggestion": None, "error": "request_failed"}
    except TimeoutError:
        return {"suggestion": None, "error": "timeout"}
    except Exception:
        return {"suggestion": None, "error": "request_failed"}
    finally:
        with _rewrite_lock:
            _rewrites.pop(key, None)


def _composer_rewrite(rid, params):
    session = _sessions.get(params.get("session_id") or "")
    main = (_main_runtime_from_agent(session.get("agent")) if session else None) or {}
    if not main.get("model") and not params.get("prefer_model"):
        main = {"provider": params.get("provider"), "model": params.get("model")}
    return _ok(rid, rewrite_prompt(params, main))


def _install_oria_composer():
    register_method("composer.rewrite", _profile_scoped(_composer_rewrite))
    register_method("composer.rewrite.cancel", _profile_scoped(_composer_cancel))
