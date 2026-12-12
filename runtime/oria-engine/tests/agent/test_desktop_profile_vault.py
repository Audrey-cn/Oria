import os

import pytest

from agent import desktop_vault as vault
from agent.secret_scope import build_profile_secret_scope


@pytest.fixture
def attached(tmp_path, monkeypatch):
    root = tmp_path / "instance"
    (root / "profiles" / "work").mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    store = {"default": {"EXAMPLE_API_KEY": "root-key"}, "work": {"EXAMPLE_API_KEY": "work-key"}}
    calls = []

    def host(method, params):
        profile = params["profile"]
        calls.append((method, profile))
        if method == "oria.vault.profile_secrets":
            return {"secrets": dict(store.get(profile, {}))}
        assert method == "oria.vault.profile_update"
        key, value = params["key"], params["value"]
        previous = store[profile].pop(key, None)
        if value is not None:
            store[profile][key] = value
        return {"ok": True, "found": previous is not None}

    vault.attach_profile_host(host, root)
    try:
        yield root, store, calls, host
    finally:
        vault.detach_profile_host(host)


def test_profile_cache_overlay_invalidation_and_detach(attached, tmp_path, monkeypatch):
    root, store, calls, host = attached
    work = root / "profiles/work"
    (work / ".env").write_text("EXAMPLE_API_KEY=file-key\nCONFIG_MODE=debug\n")
    monkeypatch.setenv("EXAMPLE_API_KEY", "ambient")
    assert build_profile_secret_scope(work)["EXAMPLE_API_KEY"] == "work-key"
    assert build_profile_secret_scope(root)["EXAMPLE_API_KEY"] == "root-key"
    assert build_profile_secret_scope(work)["CONFIG_MODE"] == "debug"
    assert "EXAMPLE_API_KEY" not in build_profile_secret_scope(tmp_path / "other/profiles/work")
    assert calls == [("oria.vault.profile_secrets", "work"), ("oria.vault.profile_secrets", "default")]
    store["work"]["EXAMPLE_API_KEY"] = "rotated"
    vault.invalidate_profile_secrets("work")
    assert build_profile_secret_scope(work)["EXAMPLE_API_KEY"] == "rotated"
    assert os.environ["EXAMPLE_API_KEY"] == "ambient"
    vault.detach_profile_host(host)
    assert vault.fetch_profile_secrets("work") == {}
    assert build_profile_secret_scope(work)["EXAMPLE_API_KEY"] == "file-key"


def test_save_rotate_disconnect_without_plaintext_or_restart(attached, monkeypatch):
    from oria_core_cli import credential_lifecycle as lifecycle
    from oria_core_cli.config import reload_env
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_cli.web_routers import config_env
    from agent.secret_scope import get_secret
    root, store, calls, _ = attached
    work = root / "profiles/work"
    path = work / ".env"
    path.write_text("EXAMPLE_API_KEY=old-file-value\nKEEP=yes\n")
    (work / "config.yaml").write_text("model:\n  api_key: old-file-value\n")
    monkeypatch.setattr(lifecycle, "_providers_for_env_var", lambda key: [])
    monkeypatch.setattr(config_env, "_channel_managed_env_keys", lambda: set())
    monkeypatch.setattr(config_env, "_catalog_provider_env_metadata", lambda: {})
    with _profile_scope(work):
        lifecycle.update_vault_credential("EXAMPLE_API_KEY", "first-secret")
        lifecycle.update_vault_credential("EXAMPLE_API_KEY", "second-secret")
        assert get_secret("EXAMPLE_API_KEY") == "second-secret"
        import logging
        from agent.redact import RedactingFormatter
        record = logging.makeLogRecord({"msg": "rotated first-secret to second-secret"})
        assert RedactingFormatter().format(record) == "rotated «redacted-vault-secret» to «redacted-vault-secret»"
        assert "second-secret" not in (work / "config.yaml").read_text()
        assert "old-file-value" not in (work / "config.yaml").read_text()
        assert path.read_text() == "KEEP=yes\n"
        reload_env()
        assert get_secret("EXAMPLE_API_KEY") == "second-secret"
        assert os.environ.get("EXAMPLE_API_KEY") != "second-secret"
        row = config_env._get_env_vars_sync()["EXAMPLE_API_KEY"]
        assert row["is_set"] and "second-secret" not in row["redacted_value"]
        assert lifecycle.update_vault_credential("EXAMPLE_API_KEY", None)["found"]
        assert get_secret("EXAMPLE_API_KEY") is None
    assert store["default"] == {"EXAMPLE_API_KEY": "root-key"}


def test_updates_refresh_other_live_scopes_and_leave_child_env_clean(attached):
    from oria_core_cli.credential_lifecycle import update_vault_credential
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from tools.environments.local import served_profile_child_env

    root, _, _, _ = attached
    home = root / "profiles/work"
    running = build_profile_secret_scope(home)
    with _profile_scope(home):
        update_vault_credential("EXAMPLE_API_KEY", "rotated-live")
        assert running["EXAMPLE_API_KEY"] == "rotated-live"
        assert "EXAMPLE_API_KEY" not in served_profile_child_env(base={}, target_home=home, inherit_credentials=True)
        update_vault_credential("EXAMPLE_API_KEY", None)
        assert "EXAMPLE_API_KEY" not in running


def test_authenticated_env_routes_use_vault_and_detached_routes_use_file(attached):
    from fastapi.testclient import TestClient
    from oria_core_cli.web_server import app, _SESSION_TOKEN
    root, store, _, host = attached
    client = TestClient(app)
    headers = {"X-Oria-Core-Session-Token": _SESSION_TOKEN}
    data = {"key": "EXAMPLE_API_KEY", "value": "fresh-test-key"}
    assert client.put("/api/env", headers=headers, json=data).status_code == 200
    assert store["default"]["EXAMPLE_API_KEY"] == data["value"]
    assert not (root / ".env").exists()
    row = client.get("/api/env", headers=headers).json()["EXAMPLE_API_KEY"]
    assert row["is_set"] and data["value"] not in row["redacted_value"]
    assert client.request("DELETE", "/api/env", headers=headers, json={"key": data["key"]}).status_code == 200
    assert data["key"] not in store["default"]
    vault.detach_profile_host(host)
    assert client.put("/api/env", headers=headers, json=data).status_code == 200
    assert data["value"] in (root / ".env").read_text()


def test_registered_model_mutations_and_invalidation_are_profile_scoped(attached, monkeypatch):
    from types import SimpleNamespace
    from tui_gateway import server

    root, store, _, _ = attached
    work = root / "profiles/work"
    key = "EXAMPLE_API_KEY"
    monkeypatch.setattr(server, "_oria_core_home", root)
    monkeypatch.setattr(server, "_profile_home", lambda p: work if p == "work" else None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda p: p in {"default", "work"})
    monkeypatch.setattr("oria_core_cli.auth.PROVIDER_REGISTRY", {
        "test-provider": SimpleNamespace(name="Test", auth_type="api_key", api_key_env_vars=(key,))
    })
    monkeypatch.setattr(server, "_model_picker_context", lambda _: object())
    monkeypatch.setattr("oria_core_cli.inventory.build_models_payload", lambda *a, **kw: {"providers": []})

    def rpc(method, **params):
        response = server.handle_request({"method": method, "id": 1, "params": {"profile": "work", **params}})
        assert "error" not in response, response
        return response["result"]

    running = build_profile_secret_scope(work)
    store["work"][key] = "external-rotation"
    rpc("vault.invalidate_profile")
    assert running[key] == "external-rotation"
    result = rpc("model.save_key", provider="test-provider", vault_backed=True, api_key="secure-key")
    assert result["provider"]["authenticated"] and "secure-key" not in str(result)
    assert running[key] == store["work"][key] == "secure-key"
    assert not (work / ".env").exists()
    rpc("model.save_key", slug="test-provider", api_key="legacy-rotation")
    assert running[key] == store["work"][key] == "legacy-rotation"
    assert not (work / ".env").exists()
    rpc("model.disconnect", provider="test-provider", vault_backed=True)
    assert key not in running and key not in store["work"]
    assert store["default"][key] == "root-key"


def test_request_client_uses_rotated_key_during_same_turn(attached):
    from agent.client_lifecycle import ClientLifecycleMixin
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    root, _, _, _ = attached
    home = root / "profiles/work"
    agent = ClientLifecycleMixin()
    agent.provider = "anthropic"
    agent.model = "test-model"
    agent._anthropic_api_key = "first-key"
    with _profile_scope(home):
        vault.update_profile_secret(home, "ANTHROPIC_API_KEY", "first-key")
        assert agent._request_anthropic_client_key()[1] == "first-key"
        vault.update_profile_secret(home, "ANTHROPIC_API_KEY", "second-key")
        assert agent._request_anthropic_client_key()[1] == "second-key"
        vault.update_profile_secret(home, "ANTHROPIC_API_KEY", None)
        with pytest.raises(RuntimeError, match="disconnected"):
            agent._request_anthropic_client_key()
        agent._anthropic_api_key = "separate-explicit-key"
        assert agent._request_anthropic_client_key()[1] == "separate-explicit-key"


def test_startup_migrates_only_local_literals_and_reconciles_running_scopes(tmp_path, monkeypatch):
    from oria_core_cli.profile_vault_migration import migrate_attached_profiles
    from tui_gateway.launch_profile_policy import launch_profile_scope_if_multiplexed
    from agent.secret_scope import get_secret

    root = tmp_path / "instance"
    root.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    key = "EXAMPLE_API_KEY"
    keep = "MODEL=demo\nSECRET_TOKEN=op://account/key\nMAX_TOKENS=4000\n"
    (root / ".env").write_text(f"{key}=file-value\n" + keep)
    (root / "config.yaml").write_text("model:\n  api_key: file-value\n")
    calls = []
    store = {}

    def host(method, params):
        if method == "oria.vault.profile_secrets":
            return {"secrets": dict(store)}
        assert method == "oria.vault.profile_migrate" and params == {"profile": "default", "keys": [key]}
        calls.append(params)
        # The Electron migration test exercises this commit and atomic file edit.
        store[key] = "file-value"
        (root / ".env").write_text(keep)
        return {"migrated": [key]}

    vault.attach_profile_host(host, root)
    try:
        running = build_profile_secret_scope(root)
        migrate_attached_profiles(root, host)
        migrate_attached_profiles(root, host)
        assert len(calls) == 1 and running[key] == "file-value"
        assert "file-value" not in (root / "config.yaml").read_text()
        assert (root / ".env").read_text() == keep
        with launch_profile_scope_if_multiplexed():
            assert get_secret(key) == "file-value"
        vault.detach_profile_host(host)
        assert key not in running
    finally:
        vault.detach_profile_host(host)
