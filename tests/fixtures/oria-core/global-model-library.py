"""Exercise the managed global model library with isolated on-disk profiles."""
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import socket

sys.path.insert(0, sys.argv[1])
output = sys.stdout
def deny_network(*args, **kwargs):
    raise AssertionError("Model-library regression probes must not use network")
socket.socket.connect = deny_network
for name in list(os.environ):
    if name.endswith(("_KEY", "_TOKEN", "_SECRET", "_PASSWORD")):
        os.environ.pop(name, None)

with tempfile.TemporaryDirectory(prefix="newcc-model-library-") as temp:
    os.environ["HOME"] = os.environ["USERPROFILE"] = temp
    root = Path(temp) / "oria-core"
    profile = root / "profiles" / "writer"
    profile.mkdir(parents=True)
    root_config = {"model": {"provider": "custom:shared", "default": "root-model"}, "auxiliary": {"free_only": False}, "providers": {
        "shared": {"name": "Shared", "api": "https://example.invalid/v1", "key_env": "SHARED_API_KEY",
                   "transport": "chat_completions", "models": {"profile-model": {}}, "default_model": "profile-model"}
    }}
    profile_config = {"model": {"provider": "custom:shared", "default": "profile-model"},
                      "auxiliary": {"free_only": True, "compression": {"provider": "custom:shared", "model": "profile-model"},
                                    "vision": {"provider": "openrouter", "model": "fixture/profile-vision:free"}}}
    (root / "config.yaml").write_text(json.dumps(root_config))
    (root / ".env").write_text("SHARED_API_KEY=global-model-key\nOPENAI_API_KEY=global-openai-key\nOPENROUTER_API_KEY=global-router-key\nTOOL_SECRET=global-tool-secret\n")
    profile_path = profile / "config.yaml"
    profile_path.write_text(json.dumps(profile_config))
    (profile / ".env").write_text("TOOL_SECRET=profile-tool-secret\n")
    original_config = profile_path.read_bytes()
    os.environ["ORIA_CORE_HOME"] = str(root)
    os.environ["NEW_CC_GLOBAL_MODEL_LIBRARY"] = "1"

    scenario = sys.argv[2] if len(sys.argv) > 2 else "normal"
    if scenario in {"worker", "bypass"}:
        from agent.safe_worker_policy import _bind_worker_config, _bind_safe_worker_policy
        snapshot = {**profile_config, "providers": root_config["providers"]}
        if scenario == "worker":
            _bind_worker_config(snapshot)
        else:
            _bind_safe_worker_policy(safe_mode=True, ignore_user_config=True, config=profile_config)

    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_cli.runtime_provider import resolve_runtime_provider, load_config
    from oria_core_cli.newcc_model_library import model_library_scope, using_model_library
    from oria_core_constants import get_oria_core_home
    from agent.secret_scope import get_secret_str
    from agent import auxiliary_client

    with _profile_scope(profile):
        assert get_secret_str("TOOL_SECRET") == "profile-tool-secret"
        if scenario == "bypass":
            from oria_core_cli.newcc_model_library import model_library_home
            assert model_library_home() is None
            print("PASS: bypass worker never enters global model library")
            sys.exit(0)
        @using_model_library
        def delayed_token():
            return {"api_key": lambda: get_secret_str("SHARED_API_KEY", "")}
        token_provider = delayed_token()["api_key"]
        assert token_provider() == "global-model-key"
        assert get_secret_str("TOOL_SECRET") == "profile-tool-secret"
        runtime = resolve_runtime_provider(requested="custom:shared", target_model="profile-model")
        assert runtime["api_key"] == "global-model-key"
        assert runtime["base_url"] == "https://example.invalid/v1"
        builtin = resolve_runtime_provider(requested="openai", target_model="gpt-5")
        assert builtin["api_key"] == "global-openai-key"
        assert get_oria_core_home() == profile.resolve()
        assert get_secret_str("TOOL_SECRET") == "profile-tool-secret"
        if scenario == "normal":
            from gateway.session_managed_worker import _worker_config
            worker_config = _worker_config(
                SimpleNamespace(profile_id=str(profile)),
                SimpleNamespace(ignore_user_config=False, config=lambda _authority: json.loads(original_config)),
            )
            assert worker_config["providers"]["shared"]["api"] == "https://example.invalid/v1"
            assert worker_config["model"]["default"] == "profile-model"
            from tui_gateway import server
            switched = server._apply_model_switch(
                "", {"agent": None, "profile_home": str(profile)},
                "profile-model --provider custom:shared",
                confirm_expensive_model=True, preview_only=True,
            )
            assert switched["value"] == "profile-model"
            assert switched["confirm_required"] is False
        assert not get_secret_str("SHARED_API_KEY", "")
        # Main/aux routes remain Profile-specific inside the temporary model scope.
        with model_library_scope():
            from oria_core_cli import config as config_module
            assert config_module.load_config_readonly()["auxiliary"]["free_only"] is True
            assert load_config()["model"]["default"] == "profile-model"
            assert load_config()["auxiliary"]["compression"]["model"] == "profile-model"
        # Build a real auxiliary client without sending any network request.
        client, model = auxiliary_client.get_text_auxiliary_client("compression")
        assert model == "profile-model"
        assert client.api_key == "global-model-key"
        assert str(client.base_url).rstrip("/") == "https://example.invalid/v1"
        client.close()
        vision_provider, vision_client, vision_model = auxiliary_client.resolve_vision_provider_client()
        assert vision_provider == "openrouter"
        assert vision_client is not None
        assert vision_client.api_key == "global-router-key"
        assert vision_model == "fixture/profile-vision:free"
        vision_client.close()
        rejected, _ = auxiliary_client.resolve_provider_client("openrouter", model="fixture/paid-model")
        assert rejected is None, "The Profile's auxiliary.free_only policy must remain authoritative"
        assert get_oria_core_home() == profile.resolve()
        assert get_secret_str("TOOL_SECRET") == "profile-tool-secret"
        # Restoration also holds when credential resolution fails.
        try:
            with model_library_scope():
                raise RuntimeError("expected failure")
        except RuntimeError:
            pass
        assert get_oria_core_home() == profile.resolve()
        assert get_secret_str("TOOL_SECRET") == "profile-tool-secret"
    assert profile_path.read_bytes() == original_config
    assert "global-model-key" not in profile_path.read_text()
    if scenario == "normal":
        with _profile_scope(profile):
            persisted = server._apply_model_switch(
                "", {"agent": None, "profile_home": str(profile)},
                "profile-model --provider custom:shared",
                confirm_expensive_model=True, persist_override=True,
            )
            assert persisted["value"] == "profile-model"
        from oria_core_cli.config import read_user_config_raw
        saved = read_user_config_raw(profile_path)
        assert saved["model"]["default"] == "profile-model"
        assert saved["auxiliary"] == profile_config["auxiliary"]
        assert not saved.get("providers")
        assert "global-model-key" not in profile_path.read_text()
        assert (root / "config.yaml").read_text() == json.dumps(root_config)
        os.environ.pop("NEW_CC_GLOBAL_MODEL_LIBRARY")
        from oria_core_cli.newcc_model_library import model_library_home
        with _profile_scope(profile):
            assert model_library_home() is None
            with model_library_scope():
                assert get_oria_core_home() == profile.resolve()
                assert not load_config().get("providers", {}).get("shared")
            original_key = lambda: "standalone-key"
            @using_model_library
            def standalone_token():
                return {"api_key": original_key}
            assert standalone_token()["api_key"] is original_key
    print("PASS: main and auxiliary use global credentials; Profile routes, tool secrets and config remain isolated", file=output)
