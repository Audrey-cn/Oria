from __future__ import annotations

"""Gateway contract tests for Profile-scoped messaging management."""


from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import threading
from types import SimpleNamespace

import pytest
import oria_core_yaml as yaml

from tui_gateway import server
from gateway.pairing import PairingStore
from oria_core_cli import messaging_management
from oria_core_cli.messaging_management import (
    _inventory_platform,
    _list_platform_payloads,
    list_messaging_platforms,
    test_messaging_platform_state as project_messaging_platform_state,
)


def _gateway_rpc(method: str, params: dict) -> dict:
    response = server.handle_request({
        "id": "messaging",
        "method": method,
        "params": params,
    })
    response.setdefault("error", None)
    return response


@pytest.fixture
def gateway_rpc():
    return _gateway_rpc


@pytest.fixture
def tmp_profiles(tmp_path, monkeypatch):
    default = tmp_path / ".oria-core"
    profiles = default / "profiles"
    work = profiles / "work"
    research = profiles / "research"
    current = profiles / "current"
    for home in (default, work, research, current):
        home.mkdir(parents=True, exist_ok=True)
        (home / "config.yaml").write_text("{}\n", encoding="utf-8")
        (home / ".env").write_text("", encoding="utf-8")

    (work / ".env").write_text(
        "FEISHU_APP_ID=work-app\nFEISHU_APP_SECRET=work-secret-value\n",
        encoding="utf-8",
    )
    (work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"enabled": True}}}),
        encoding="utf-8",
    )
    (current / ".env").write_text(
        "FEISHU_APP_ID=current-app\nFEISHU_APP_SECRET=current-secret-value\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(default))
    for key in ("FEISHU_APP_ID", "FEISHU_APP_SECRET"):
        monkeypatch.delenv(key, raising=False)
    return type(
        "Profiles",
        (),
        {
            "default": default,
            "work": work,
            "research": research,
            "current": current,
        },
    )()


def _platform(catalog: dict, platform_id: str) -> dict:
    return next(row for row in catalog["platforms"] if row["id"] == platform_id)


def _env_value(path: Path, key: str) -> str | None:
    prefix = f"{key}="
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith(prefix):
            return line[len(prefix) :].strip().strip('"').strip("'")
    return None


def test_messaging_catalog_reads_only_target_profile(tmp_profiles):
    assert PairingStore(profile="work").generate_code("feishu", "user-1")
    work = list_messaging_platforms("work")
    research = list_messaging_platforms("research")
    current = list_messaging_platforms("current")

    assert _platform(work, "feishu")["configured"] is True
    assert _platform(research, "feishu")["configured"] is False
    assert _platform(current, "feishu")["configured"] is True
    assert work["pending_pairing_count"] == 1
    assert research["pending_pairing_count"] == 0
    encoded = json.dumps(work)
    assert "work-secret-value" not in encoded
    assert "FEISHU_APP_SECRET" not in encoded


def test_wecom_needs_both_bot_id_and_secret(tmp_profiles):
    env = tmp_profiles.research / ".env"
    env.write_text("WECOM_BOT_ID=test-bot\n", encoding="utf-8")
    bot = _platform(list_messaging_platforms("research"), "wecom")
    assert not bot["configured"]
    assert {f["key"] for f in bot["fields"] if f["required"]} == {"bot_id", "secret"}
    env.write_text("WECOM_BOT_ID=test-bot\nWECOM_SECRET=test-bot-secret\n", encoding="utf-8")
    configured = _platform(list_messaging_platforms("research"), "wecom")
    assert configured["configured"]
    assert "test-bot-secret" not in json.dumps(configured)


def test_gateway_messaging_list_is_exact_and_secret_free(gateway_rpc, tmp_profiles):
    assert (
        gateway_rpc("messaging.platforms.list", {"profile": "work", "extra": 1})[
            "error"
        ]["code"]
        == 4000  # Upstream wire validation rejects unknown fields before the handler.
    )

    result = gateway_rpc("messaging.platforms.list", {"profile": "work"})["result"]

    assert result["profile"] == "work"
    assert result["pending_pairing_count"] == 0
    assert all(
        "value" not in field
        and "redacted_value" not in field
        and not field["key"].startswith("FEISHU_")
        and re.search(r"\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b", field["label"]) is None
        and re.search(r"\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b", field["description"]) is None
        for row in result["platforms"]
        for field in row["fields"]
    )


def test_named_current_is_exact_across_gateway_while_http_current_remains_alias(
    gateway_rpc, tmp_profiles, monkeypatch
):
    """`current` is a valid named Agent, not the dashboard's legacy alias."""
    (tmp_profiles.current / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"enabled": True}}}),
        encoding="utf-8",
    )
    default_before = (tmp_profiles.default / ".env").read_text(encoding="utf-8")

    updated = gateway_rpc(
        "messaging.platforms.update",
        {
            "profile": "current",
            "platform_id": "feishu",
            "enabled": None,
            "fields": {"app_secret": "named-current-rotated-secret"},
            "clear_fields": [],
        },
    )
    assert updated["error"] is None
    assert "named-current-rotated-secret" in (
        tmp_profiles.current / ".env"
    ).read_text(encoding="utf-8")
    assert (tmp_profiles.default / ".env").read_text(encoding="utf-8") == default_before

    assert PairingStore(profile="current").generate_code("feishu", "named-current-user")
    assert gateway_rpc("messaging.pairing.list", {"profile": "current"})["result"][
        "pending"
    ][0]["user_id"] == "named-current-user"
    assert gateway_rpc("messaging.pairing.list", {"profile": "default"})["result"][
        "pending"
    ] == []

    listed = gateway_rpc("messaging.platforms.list", {"profile": "current"})["result"]
    assert _platform(listed, "feishu")["configured"] is True
    tested = gateway_rpc(
        "messaging.platforms.test",
        {"profile": "current", "platform_id": "feishu"},
    )["result"]
    assert tested["profile"] == "current"
    assert tested["state"] == "gateway_stopped"

    from oria_core_cli import web_server

    spawned: list[tuple[list[str], str]] = []
    from oria_core_cli import web_server_gateway as action_owner
    monkeypatch.setattr(action_owner, "_ACTION_PROCS", {})
    monkeypatch.setattr(action_owner, "_ACTION_COMMANDS", {})
    monkeypatch.setattr(web_server, "_LAST_GATEWAY_RESTART", None)
    monkeypatch.setattr(
        action_owner,
        "_spawn_oria_core_action",
        lambda command, action: (
            spawned.append((list(command), action))
            or SimpleNamespace(pid=4321, poll=lambda: None)
        ),
    )
    restarted = gateway_rpc(
        "messaging.gateway.restart",
        {
            "profile": "current",
            "platform_id": "feishu",
            "generation": updated["result"]["generation"],
        },
    )
    assert restarted["error"] is None
    assert spawned == [(["-p", "current", "gateway", "restart"], "gateway-restart")]

    # FastAPI's established `profile=current` spelling remains an alias for
    # the dashboard process/default home and therefore sees its disabled row.
    http_alias = project_messaging_platform_state(
        "feishu",
        "current",
        health_url=None,
        pid_probe=lambda *args, **kwargs: None,
        runtime_reader=lambda *args, **kwargs: None,
        runtime_pid_probe=lambda *args, **kwargs: None,
    )
    assert http_alias["state"] == "disabled"


@pytest.mark.parametrize("ready", [True, False])
def test_whatsapp_inventory_reports_only_local_qr_availability(tmp_profiles, monkeypatch, ready):
    from tui_gateway import whatsapp_onboarding as wa

    def probe():
        if ready:
            return "/private/node", "/private/bridge.js"
        raise wa.MissingBridge("/private/not-installed")

    monkeypatch.setattr(wa, "bridge_command", probe)
    catalog = _gateway_rpc("messaging.platforms.list", {"profile": "default"})["result"]
    assert _platform(catalog, "whatsapp")["qr_available"] is ready
    assert all("qr_available" not in row for row in catalog["platforms"] if row["id"] not in {"whatsapp", "feishu", "dingtalk", "wecom", "qqbot"})
    assert "/private/" not in json.dumps(catalog)


def test_public_inventory_sanitizes_sensitive_runtime_errors():
    row = _inventory_platform({
        "id": "feishu",
        "name": "Feishu / Lark",
        "enabled": True,
        "configured": True,
        "state": "error",
        "gateway_running": False,
        "error_message": "failed reading /tmp/profiles/work/.env: token=private",
        "env_vars": [],
    })

    assert (
        row["error_message"]
        == "Channel reported an error. Review gateway logs for details."
    )
    assert "/tmp/" not in json.dumps(row)

    credential_row = _inventory_platform({
        "id": "slack",
        "name": "Slack",
        "enabled": True,
        "configured": True,
        "state": "error",
        "gateway_running": False,
        "error_message": "connection rejected for xoxb-private-value",
        "env_vars": [],
    })
    assert (
        credential_row["error_message"]
        == "Channel reported an error. Review gateway logs for details."
    )

    delimited_path_row = _inventory_platform({
        "id": "matrix",
        "name": "Matrix",
        "enabled": True,
        "configured": True,
        "state": "error",
        "gateway_running": False,
        "error_message": "open(/tmp/profiles/work/.env) failed",
        "env_vars": [],
    })
    assert (
        delimited_path_row["error_message"]
        == "Channel reported an error. Review gateway logs for details."
    )

    raw_identifier_row = _inventory_platform({
        "id": "plugin",
        "name": "Plugin",
        "enabled": False,
        "configured": False,
        "state": "not_configured",
        "gateway_running": False,
        "error_message": None,
        "env_vars": [
            {
                "key": "TOKEN",
                "prompt": "TOKEN",
                "description": "Set TOKEN from ~/private/channel-token before connecting",
                "required": True,
                "advanced": False,
                "is_set": False,
            }
        ],
    })
    assert raw_identifier_row["fields"][0]["label"] == "Token"
    assert "TOKEN" not in json.dumps(raw_identifier_row)
    assert "~/private" not in json.dumps(raw_identifier_row)

    credential_metadata_row = _inventory_platform({
        "id": "slack",
        "name": "Slack",
        "enabled": False,
        "configured": False,
        "state": "not_configured",
        "gateway_running": False,
        "error_message": None,
        "env_vars": [
            {
                "key": "SLACK_BOT_TOKEN",
                "prompt": "Paste xoxb-private-value here",
                "description": "Use xoxb-private-value to connect",
                "required": True,
                "advanced": False,
                "is_set": False,
            }
        ],
    })
    assert credential_metadata_row["fields"][0]["label"] == "Bot token"
    assert credential_metadata_row["fields"][0]["description"] == ""
    assert "xoxb-private-value" not in json.dumps(credential_metadata_row)

    short_secret_row = _inventory_platform(
        {
            "id": "matrix",
            "name": "Matrix",
            "enabled": True,
            "configured": True,
            "state": "error",
            "gateway_running": False,
            "error_message": "connection rejected abc",
            "env_vars": [],
        },
        sensitive_values={"abc"},
    )
    assert (
        short_secret_row["error_message"]
        == "Channel reported an error. Review gateway logs for details."
    )

    unc_row = _inventory_platform({
        "id": "matrix",
        "name": "Matrix",
        "enabled": True,
        "configured": True,
        "state": "error",
        "gateway_running": False,
        "error_message": r"path:\\server\share\profiles\work\.env",
        "env_vars": [
            {
                "key": "MATRIX_ACCESS_TOKEN",
                "prompt": "Credential file",
                "description": r"path:\\server\share\secrets\matrix-token",
                "required": True,
                "advanced": False,
                "is_set": False,
            }
        ],
    })
    encoded_unc = json.dumps(unc_row)
    assert unc_row["error_message"] == (
        "Channel reported an error. Review gateway logs for details."
    )
    assert "server" not in encoded_unc
    assert "share" not in encoded_unc

    public_url_row = _inventory_platform({
        "id": "matrix",
        "name": "Matrix",
        "enabled": False,
        "configured": False,
        "state": "not_configured",
        "gateway_running": False,
        "error_message": None,
        "env_vars": [
            {
                "key": "MATRIX_HOMESERVER",
                "prompt": "Homeserver URL",
                "description": "See https://example.invalid/help",
                "required": True,
                "advanced": False,
                "is_set": False,
            }
        ],
    })
    assert public_url_row["fields"][0]["description"] == (
        "See https://example.invalid/help"
    )
    assert "configured location" in encoded_unc


def test_process_env_values_do_not_cross_default_inventory(tmp_profiles, monkeypatch):
    opaque_value = "opaquecredentialvalue123"
    monkeypatch.setenv("MATRIX_HOMESERVER", opaque_value)
    original = messaging_management._messaging_platform_payload

    def payload_with_echo(entry, *args, **kwargs):
        payload = original(entry, *args, **kwargs)
        if entry["id"] == "matrix":
            payload["state"] = "error"
            payload["error_message"] = f"connection rejected for {opaque_value}"
        return payload

    monkeypatch.setattr(
        messaging_management, "_messaging_platform_payload", payload_with_echo
    )

    result = messaging_management.list_messaging_platforms("default")

    assert opaque_value not in json.dumps(result)


def test_platform_connection_test_projects_only_the_requested_platform(tmp_profiles):
    health_calls = 0

    def health_probe():
        nonlocal health_calls
        health_calls += 1
        return False, None

    project_messaging_platform_state(
        "feishu",
        "work",
        health_url="http://gateway.invalid",
        health_probe=health_probe,
        pid_probe=lambda *args, **kwargs: None,
        runtime_reader=lambda *args, **kwargs: None,
        runtime_pid_probe=lambda *args, **kwargs: None,
    )

    assert health_calls == 1


def test_platform_inventory_reuses_one_liveness_snapshot(tmp_profiles, monkeypatch):
    catalog = messaging_management._messaging_platform_catalog()[:2]
    monkeypatch.setattr(
        messaging_management,
        "_messaging_platform_catalog",
        lambda: catalog,
    )
    health_calls = 0

    def health_probe():
        nonlocal health_calls
        health_calls += 1
        return health_calls == 1, {"pid": 1234}

    _, platforms = _list_platform_payloads(
        "work",
        health_url="http://gateway.invalid",
        health_probe=health_probe,
        pid_probe=lambda *args, **kwargs: None,
        runtime_reader=lambda *args, **kwargs: None,
        runtime_pid_probe=lambda *args, **kwargs: None,
    )

    assert health_calls == 1
    assert len(platforms) == 2
    assert {row["gateway_running"] for row in platforms} == {True}


def test_gateway_update_is_exact_profile_scoped_and_secret_free(
    gateway_rpc, tmp_profiles, caplog
):
    secret = "task-six-feishu-secret-sentinel"
    caplog.set_level("INFO")

    updated = gateway_rpc(
        "messaging.platforms.update",
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": True,
            "fields": {"app_secret": secret},
            "clear_fields": ["app_id"],
        },
    )
    generation = updated["result"].pop("generation")
    assert re.fullmatch(r"[0-9a-f]{16}", generation)
    assert updated == {
        "jsonrpc": "2.0",
        "id": "messaging",
        "result": {"ok": True, "profile": "work", "platform": "feishu"},
        "error": None,
    }

    assert secret in (tmp_profiles.work / ".env").read_text(encoding="utf-8")
    assert secret not in (tmp_profiles.research / ".env").read_text(encoding="utf-8")
    assert "FEISHU_APP_ID=" not in (tmp_profiles.work / ".env").read_text(
        encoding="utf-8"
    )
    assert secret not in caplog.text

    for invalid in (
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": None,
            "fields": {"FEISHU_APP_SECRET": secret},
            "clear_fields": [],
        },
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": None,
            "fields": {},
            "clear_fields": ["app_secret", "app_secret"],
        },
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": None,
            "fields": {"app_secret": secret},
            "clear_fields": ["app_secret"],
        },
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": None,
            "fields": {},
            "clear_fields": [],
            "extra": True,
        },
    ):
        response = gateway_rpc("messaging.platforms.update", invalid)
        # Unknown keys belong to the upstream closed wire envelope; domain
        # validation (duplicate clears, conflicting fields) keeps NewCC's 4006.
        assert response["error"]["code"] == (4000 if "extra" in invalid else 4006)
        assert secret not in json.dumps(response)


def test_concurrent_channel_clear_and_set_are_one_profile_transaction(
    tmp_profiles, monkeypatch
):
    """Independent owners cannot resurrect a cleared value or lose a set."""
    from oria_core_cli import config as config_module

    original_atomic_replace = config_module.atomic_replace
    write_barrier = threading.Barrier(2)

    def racing_replace(source, destination):
        if Path(destination).name == ".env":
            try:
                write_barrier.wait(timeout=0.25)
            except threading.BrokenBarrierError:
                pass
        return original_atomic_replace(source, destination)

    monkeypatch.setattr(config_module, "atomic_replace", racing_replace)

    def clear_app_id():
        return messaging_management.update_messaging_platform(
            profile="work",
            platform_id="feishu",
            enabled=None,
            fields={},
            clear_fields=["app_id"],
        )

    def rotate_secret():
        return messaging_management.update_messaging_platform(
            profile="work",
            platform_id="feishu",
            enabled=None,
            fields={"app_secret": "concurrent-new-secret"},
            clear_fields=[],
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        receipts = [pool.submit(clear_app_id), pool.submit(rotate_secret)]
        results = [receipt.result(timeout=5) for receipt in receipts]

    assert all(result["ok"] is True for result in results)
    assert _env_value(tmp_profiles.work / ".env", "FEISHU_APP_ID") is None
    assert (
        _env_value(tmp_profiles.work / ".env", "FEISHU_APP_SECRET")
        == "concurrent-new-secret"
    )


def _connected_runtime(pid: int, start_time: int, state: str = "connected") -> dict:
    return {
        "pid": pid,
        "start_time": start_time,
        "gateway_state": "running",
        "updated_at": "2026-08-17T00:00:00+00:00",
        "platforms": {
            "feishu": {
                "state": state,
                "updated_at": "2026-08-17T00:00:00+00:00",
            }
        },
    }


def test_channel_rotation_requires_accepted_restart_and_fresh_runtime(
    tmp_profiles
):
    prior_runtime = _connected_runtime(1234, 111)
    receipt = messaging_management.update_messaging_platform(
        profile="work",
        platform_id="feishu",
        enabled=None,
        fields={"app_secret": "rotated-connected-secret"},
        clear_fields=[],
    )
    assert re.fullmatch(r"[0-9a-f]{16}", str(receipt["generation"]))

    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, prior_runtime),
        pid_probe=lambda *args, **kwargs: 1234,
        runtime_reader=lambda *args, **kwargs: prior_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 1234,
    )
    feishu = next(row for row in rows if row["id"] == "feishu")
    assert feishu["state"] == "pending_restart"
    assert feishu["restart_generation"] == receipt["generation"]

    tested = project_messaging_platform_state(
        "feishu",
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, prior_runtime),
        pid_probe=lambda *args, **kwargs: 1234,
        runtime_reader=lambda *args, **kwargs: prior_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 1234,
    )
    assert tested["ok"] is False
    assert tested["state"] == "pending_restart"

    restarted = messaging_management.restart_messaging_gateway(
        profile="work",
        platform_id="feishu",
        generation=str(receipt["generation"]),
        restart_owner=lambda profile: (SimpleNamespace(pid=4321), False),
    )
    assert restarted == {
        "ok": True,
        "profile": "work",
        "platform": "feishu",
        "generation": receipt["generation"],
    }

    fresh_runtime = _connected_runtime(5678, 222)
    _, fresh_rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, fresh_runtime),
        pid_probe=lambda *args, **kwargs: 5678,
        runtime_reader=lambda *args, **kwargs: fresh_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 5678,
    )
    fresh = next(row for row in fresh_rows if row["id"] == "feishu")
    assert fresh["state"] == "connected"
    assert fresh["restart_generation"] is None


def test_reused_restart_cannot_accept_a_post_update_generation(tmp_profiles):
    receipt = messaging_management.update_messaging_platform(
        profile="work",
        platform_id="feishu",
        enabled=None,
        fields={"app_secret": "post-inflight-rotation"},
        clear_fields=[],
    )

    with pytest.raises(
        messaging_management.MessagingValidationError,
        match="already in progress",
    ):
        messaging_management.restart_messaging_gateway(
            profile="work",
            platform_id="feishu",
            generation=str(receipt["generation"]),
            restart_owner=lambda profile: (SimpleNamespace(pid=4321), True),
        )

    marker_payload = json.loads(
        (tmp_profiles.work / ".messaging-restart-required.json").read_text(
            encoding="utf-8"
        )
    )
    marker = marker_payload["platforms"]["feishu"]
    assert marker["generation"] == receipt["generation"]
    assert marker["accepted"] is False


def test_missing_enabled_key_with_connected_runtime_reports_connected(tmp_profiles):
    # 回归锚（#feishu-channel-misreported）：标准 CLI 用户把凭据放 .env 而从不写
    # platforms.<id>.enabled 键；网关 env 层自动启用并连上后，管理面不得把
    # 运行时 connected 降级为 disabled（UI 曾误报"已停用/未配置"）。
    (tmp_profiles.work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"streaming": True}}}),
        encoding="utf-8",
    )
    live_runtime = _connected_runtime(1234, 111)
    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, live_runtime),
        pid_probe=lambda *args, **kwargs: 1234,
        runtime_reader=lambda *args, **kwargs: live_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 1234,
    )
    feishu = next(row for row in rows if row["id"] == "feishu")
    assert feishu["enabled"] is True
    assert feishu["state"] == "connected"


def test_missing_enabled_key_with_credentials_reports_enabled_even_when_stopped(tmp_profiles):
    # 推广锚（env 层语义对齐）：凭据齐 = env 层会自动启用。键缺失 + 凭据齐 +
    # 网关停着（runtime 无条目）→ 如实上报 enabled=True + gateway_stopped，
    # 而非把"已配置待启动"压平成 disabled。configured=False 的平台不提升。
    (tmp_profiles.work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"streaming": True}}}),
        encoding="utf-8",
    )
    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (False, None),
        pid_probe=lambda *args, **kwargs: None,
        runtime_reader=lambda *args, **kwargs: None,
        runtime_pid_probe=lambda *args, **kwargs: None,
    )
    feishu = next(row for row in rows if row["id"] == "feishu")
    assert feishu["configured"] is True
    assert feishu["enabled"] is True
    assert feishu["state"] == "gateway_stopped"
    # 凭据不齐的平台（无 .env 条目）保持 disabled，不误提升。
    telegram = next(row for row in rows if row["id"] == "telegram")
    assert telegram["configured"] is False
    assert telegram["enabled"] is False
    assert telegram["state"] == "disabled"


def test_empty_required_env_platforms_are_never_auto_promoted(tmp_profiles):
    # 用户查实锚：whatsapp 等空 required_env 平台的 configured 恒真（all([])），
    # 但它们靠 QR 授权/config.yaml/连接器流程启用，从未写过 .env 凭据——
    # 不得被凭据等价推断提升为 enabled/pending_restart（否则 UI 满屏小黄灯
    # "待重启生效"，而用户什么都没配置过）。
    (tmp_profiles.work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"streaming": True}}}),
        encoding="utf-8",
    )
    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (False, None),
        pid_probe=lambda *args, **kwargs: None,
        runtime_reader=lambda *args, **kwargs: None,
        runtime_pid_probe=lambda *args, **kwargs: None,
    )
    whatsapp = next(row for row in rows if row["id"] == "whatsapp")
    # Target also checks bridge/QR setup: an empty env list is not a claim
    # that WhatsApp was configured. It must remain disabled either way.
    assert whatsapp["configured"] is False
    assert whatsapp["enabled"] is False
    assert whatsapp["state"] == "disabled"


def test_explicit_disable_keeps_user_precedence_over_stale_runtime(tmp_profiles):
    # 显式 enabled: false 保持用户意图优先：即使 runtime 残留 connected
    #（网关尚未重启的 stale 条目），仍如实上报 disabled。
    (tmp_profiles.work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"enabled": False}}}),
        encoding="utf-8",
    )
    stale_runtime = _connected_runtime(1234, 111)
    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, stale_runtime),
        pid_probe=lambda *args, **kwargs: 1234,
        runtime_reader=lambda *args, **kwargs: stale_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 1234,
    )
    feishu = next(row for row in rows if row["id"] == "feishu")
    assert feishu["enabled"] is False
    assert feishu["state"] == "disabled"


def test_disable_preserves_truthful_disabled_state_with_restart_action(tmp_profiles):
    receipt = messaging_management.update_messaging_platform(
        profile="work",
        platform_id="feishu",
        enabled=False,
        fields={},
        clear_fields=[],
    )
    stale_runtime = _connected_runtime(1234, 111)
    _, rows = _list_platform_payloads(
        "work",
        allow_current_alias=False,
        health_url="http://gateway.invalid",
        health_probe=lambda: (True, stale_runtime),
        pid_probe=lambda *args, **kwargs: 1234,
        runtime_reader=lambda *args, **kwargs: stale_runtime,
        runtime_pid_probe=lambda *args, **kwargs: 1234,
    )
    feishu = next(row for row in rows if row["id"] == "feishu")
    assert feishu["state"] == "disabled"
    assert feishu["restart_generation"] == receipt["generation"]


@pytest.mark.parametrize(
    ("secret", "secret_fragments"),
    [
        ("ascii-prefix-密钥-suffix", ("ascii-prefix", "密", "钥")),
        ("\N{NO-BREAK SPACE}trimmed-nonascii-sentinel", ("trimmed-nonascii",)),
        ("ascii-control\t-sentinel", ("ascii-control",)),
    ],
)
def test_gateway_update_rejects_non_ascii_secret_before_any_write(
    gateway_rpc, tmp_profiles, caplog, capsys, secret, secret_fragments
):
    before_env = (tmp_profiles.work / ".env").read_text(encoding="utf-8")
    before_config = (tmp_profiles.work / "config.yaml").read_text(encoding="utf-8")
    before_process = os.environ.get("FEISHU_APP_SECRET")
    caplog.set_level("INFO")

    response = gateway_rpc(
        "messaging.platforms.update",
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": False,
            "fields": {"app_secret": secret},
            "clear_fields": ["app_id"],
        },
    )
    captured = capsys.readouterr()

    assert response["error"] == {
        "code": 4006,
        "message": "Channel field values must use printable ASCII characters",
    }
    assert (tmp_profiles.work / ".env").read_text(encoding="utf-8") == before_env
    assert (tmp_profiles.work / "config.yaml").read_text(
        encoding="utf-8"
    ) == before_config
    assert os.environ.get("FEISHU_APP_SECRET") == before_process
    observable = json.dumps(response) + captured.out + captured.err + caplog.text
    assert secret not in observable
    assert all(fragment not in observable for fragment in secret_fragments)


def test_multiplex_port_conflict_is_rejected_before_any_channel_write(
    gateway_rpc, tmp_profiles
):
    (tmp_profiles.default / "config.yaml").write_text(
        yaml.safe_dump({"gateway": {"multiplex_profiles": True}}),
        encoding="utf-8",
    )
    before_env = (tmp_profiles.work / ".env").read_text(encoding="utf-8")
    (tmp_profiles.work / "config.yaml").write_text(
        yaml.safe_dump({"platforms": {"feishu": {"enabled": False}}}),
        encoding="utf-8",
    )
    before_config = (tmp_profiles.work / "config.yaml").read_text(encoding="utf-8")

    response = gateway_rpc(
        "messaging.platforms.update",
        {
            "profile": "work",
            "platform_id": "feishu",
            "enabled": True,
            "fields": {"app_secret": "must-never-be-written"},
            "clear_fields": ["app_id"],
        },
    )

    assert response["error"]["code"] == 4006
    assert "must-never-be-written" not in json.dumps(response)
    assert (tmp_profiles.work / ".env").read_text(encoding="utf-8") == before_env
    assert (tmp_profiles.work / "config.yaml").read_text(
        encoding="utf-8"
    ) == before_config


def test_gateway_platform_test_is_exact_and_returns_only_safe_bounded_receipt(
    gateway_rpc, tmp_profiles
):
    response = gateway_rpc(
        "messaging.platforms.test",
        {"profile": "work", "platform_id": "feishu"},
    )

    assert response["error"] is None
    assert response["result"]["profile"] == "work"
    assert response["result"]["platform"] == "feishu"
    assert set(response["result"]) == {"ok", "profile", "platform", "state", "message"}
    assert len(response["result"]["message"]) <= 240
    encoded = json.dumps(response)
    assert "work-secret-value" not in encoded
    assert "FEISHU_" not in encoded

    invalid = gateway_rpc(
        "messaging.platforms.test",
        {"profile": "work", "platform_id": "feishu", "extra": True},
    )
    assert invalid["error"]["code"] == 4000  # Unknown wire field, before domain validation.


def test_pairing_mutations_fence_exact_profile_platform_request_and_user(
    gateway_rpc, tmp_profiles
):
    assert PairingStore(profile="work").generate_code("feishu", "work-user", "Bee")

    listed = gateway_rpc("messaging.pairing.list", {"profile": "work"})["result"]
    assert listed["profile"] == "work"
    assert len(listed["pending"]) == 1
    request = listed["pending"][0]
    assert request == {
        "platform": "feishu",
        "request_id": request["request_id"],
        "user_id": "work-user",
        "user_name": "Bee",
    }
    assert gateway_rpc("messaging.pairing.list", {"profile": "research"})["result"] == {
        "profile": "research",
        "pending": [],
        "approved": [],
    }

    mismatch = gateway_rpc(
        "messaging.pairing.approve",
        {
            "profile": "work",
            "platform": "feishu",
            "request_id": request["request_id"],
            "user_id": "different-user",
        },
    )
    assert mismatch["error"]["code"] == 4006
    assert gateway_rpc("messaging.pairing.list", {"profile": "work"})["result"][
        "pending"
    ] == [request]

    approved = gateway_rpc(
        "messaging.pairing.approve",
        {
            "profile": "work",
            "platform": "feishu",
            "request_id": request["request_id"],
            "user_id": request["user_id"],
        },
    )
    assert approved == {
        "jsonrpc": "2.0",
        "id": "messaging",
        "result": {
            "ok": True,
            "profile": "work",
            "platform": "feishu",
            "request_id": request["request_id"],
            "user_id": "work-user",
        },
        "error": None,
    }

    wrong_profile = gateway_rpc(
        "messaging.pairing.revoke",
        {"profile": "research", "platform": "feishu", "user_id": "work-user"},
    )
    assert wrong_profile["error"]["code"] == 4006
    assert (
        len(
            gateway_rpc("messaging.pairing.list", {"profile": "work"})["result"][
                "approved"
            ]
        )
        == 1
    )

    revoked = gateway_rpc(
        "messaging.pairing.revoke",
        {"profile": "work", "platform": "feishu", "user_id": "work-user"},
    )
    assert revoked == {
        "jsonrpc": "2.0",
        "id": "messaging",
        "result": {
            "ok": True,
            "profile": "work",
            "platform": "feishu",
            "user_id": "work-user",
        },
        "error": None,
    }


def test_pairing_allowlist_mirror_is_exact_profile_scoped(
    gateway_rpc, tmp_profiles, monkeypatch
):
    default_env = tmp_profiles.default / ".env"
    work_env = tmp_profiles.work / ".env"
    research_env = tmp_profiles.research / ".env"
    default_env.write_text(
        "DEFAULT_UNRELATED=stay\n",
        encoding="utf-8",
    )
    work_env.write_text(
        work_env.read_text(encoding="utf-8")
        + "FEISHU_ALLOWED_USERS=work-existing\nWORK_UNRELATED=stay\n",
        encoding="utf-8",
    )
    research_env.write_text("RESEARCH_UNRELATED=stay\n", encoding="utf-8")
    monkeypatch.setenv("FEISHU_ALLOWED_USERS", "default-existing")
    before_configs = {
        profile: (home / "config.yaml").read_text(encoding="utf-8")
        for profile, home in {
            "default": tmp_profiles.default,
            "work": tmp_profiles.work,
            "research": tmp_profiles.research,
        }.items()
    }

    def pending_request(profile: str, user_id: str) -> dict:
        assert PairingStore(profile=profile).generate_code("feishu", user_id)
        listed = gateway_rpc("messaging.pairing.list", {"profile": profile})["result"]
        return next(row for row in listed["pending"] if row["user_id"] == user_id)

    work_request = pending_request("work", "work-user")
    assert (
        gateway_rpc(
            "messaging.pairing.approve",
            {
                "profile": "work",
                "platform": "feishu",
                "request_id": work_request["request_id"],
                "user_id": work_request["user_id"],
            },
        )["error"]
        is None
    )

    assert _env_value(work_env, "FEISHU_ALLOWED_USERS") == "work-existing,work-user"
    assert _env_value(default_env, "FEISHU_ALLOWED_USERS") is None
    assert os.environ["FEISHU_ALLOWED_USERS"] == "default-existing"
    assert research_env.read_text(encoding="utf-8") == "RESEARCH_UNRELATED=stay\n"

    default_request = pending_request("default", "default-user")
    assert (
        gateway_rpc(
            "messaging.pairing.approve",
            {
                "profile": "default",
                "platform": "feishu",
                "request_id": default_request["request_id"],
                "user_id": default_request["user_id"],
            },
        )["error"]
        is None
    )

    assert _env_value(default_env, "FEISHU_ALLOWED_USERS") == (
        "default-existing,default-user"
    )
    assert os.environ["FEISHU_ALLOWED_USERS"] == "default-existing,default-user"
    assert _env_value(work_env, "FEISHU_ALLOWED_USERS") == "work-existing,work-user"

    assert (
        gateway_rpc(
            "messaging.pairing.revoke",
            {"profile": "work", "platform": "feishu", "user_id": "work-user"},
        )["error"]
        is None
    )
    assert _env_value(work_env, "FEISHU_ALLOWED_USERS") == "work-existing"
    assert _env_value(default_env, "FEISHU_ALLOWED_USERS") == (
        "default-existing,default-user"
    )
    assert os.environ["FEISHU_ALLOWED_USERS"] == "default-existing,default-user"

    assert (
        gateway_rpc(
            "messaging.pairing.revoke",
            {
                "profile": "default",
                "platform": "feishu",
                "user_id": "default-user",
            },
        )["error"]
        is None
    )
    assert _env_value(default_env, "FEISHU_ALLOWED_USERS") == "default-existing"
    assert os.environ["FEISHU_ALLOWED_USERS"] == "default-existing"
    assert _env_value(work_env, "FEISHU_ALLOWED_USERS") == "work-existing"
    assert research_env.read_text(encoding="utf-8") == "RESEARCH_UNRELATED=stay\n"
    assert {
        profile: (home / "config.yaml").read_text(encoding="utf-8")
        for profile, home in {
            "default": tmp_profiles.default,
            "work": tmp_profiles.work,
            "research": tmp_profiles.research,
        }.items()
    } == before_configs
