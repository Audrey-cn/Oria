"""NewCC desktop responses for pending event prompts."""
from .method_ctx import HandlerRegistry
_registry = HandlerRegistry()
method = _registry.method
@method("clarify.respond")
def _(rid, params: dict) -> dict:
    # allow_expired=True: a clarify can time out server-side (its entry is popped
    # from _pending) while the card is still visible — common when a WebSocket
    # reconnect during the wait drops tool.complete. A late answer must resolve
    # gracefully instead of hitting the raw 4009 "no pending answer request".
    return _respond(rid, params, "answer", allow_expired=True, prompt_event="clarify.request")


@method("terminal.read.respond")
def _(rid, params: dict) -> dict:
    # `text` is a JSON string of the serialized terminal buffer + line metadata.
    # allow_expired=True: the read_terminal tool's _block() uses a short 30s
    # timeout, so a slow renderer losing the race is the common case — a late
    # response must not error after the tool already returned empty.
    return _respond(rid, params, "text", allow_expired=True, prompt_event="terminal.read.request")


@method("preview.read.respond")
def _(rid, params: dict) -> dict:
    # `text` is a JSON string of the active preview tab's serialized contents.
    # allow_expired=True for the same reason as terminal.read: the tool's
    # bounded wait can expire while a slow page extraction is still running.
    return _respond(rid, params, "text", allow_expired=True, prompt_event="preview.read.request")


@method("preview.act.respond")
def _(rid, params: dict) -> dict:
    if not isinstance(params.get("request_id"), str) or not isinstance(params.get("text"), str):
        return _err(rid, 4000, "preview.act.respond requires a request_id and JSON text")
    if current_transport() is not _stdio_transport:
        return _ok(rid, {"status": "expired"})
    return _respond(rid, params, "text", allow_expired=True, prompt_event="preview.act.request")


@method("window.read.respond")
def _(rid, params: dict) -> dict:
    # `text` is a JSON string describing the OS window underneath the Hermes
    # window (read_window_below tool). allow_expired=True for the same reason
    # as terminal.read: the tool's bounded wait can expire while the renderer's
    # round-trip to the main process is still in flight.
    return _respond(rid, params, "text", allow_expired=True, prompt_event="window.read.request")


@method("sudo.respond")
def _(rid, params: dict) -> dict:
    return _respond(rid, params, "password", allow_expired=True, prompt_event="sudo.request")


@method("secret.respond")
def _(rid, params: dict) -> dict:
    return _respond(rid, params, "value", allow_expired=True, prompt_event="secret.request")


def register(server):
    _registry.install(server)
