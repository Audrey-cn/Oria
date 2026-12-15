"""Desktop QR setup against local Profile files, adapters, and the real sender gate."""

import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from agent import secret_scope
from gateway.config import Platform, load_gateway_config
from gateway.platform_registry import platform_registry
from gateway.session import SessionSource
from oria_core_cli import config, messaging_management as messaging
from oria_core_provider_reference import profile_mutation_fence

_SECRET = "issuer-secret-fake-fixture"
_BOTS = {
    "dingtalk": {"client_id": "dt_fixture", "client_secret": _SECRET},
    "wecom": {"bot_id": "wc_fixture", "secret": _SECRET},
    "qqbot": {"app_id": "12345", "client_secret": _SECRET},
}


@pytest.fixture
def homes(tmp_path, monkeypatch):
    root = tmp_path / "core"
    work = root / "profiles/work"
    for home in (root, work):
        home.mkdir(parents=True)
        (home / ".env").write_bytes(b"# retain me\nOTHER_KEY=unrelated")
        (home / "config.yaml").write_text("platforms: {slack: {enabled: false}}\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    return root, work


def _item(platform, profile="work"):
    catalog = messaging.list_messaging_platforms(profile)
    assert _SECRET not in json.dumps(catalog)
    return next(row for row in catalog["platforms"] if row["id"] == platform)


def _save(platform, profile="work", fields=None):
    from tui_gateway import bot_onboarding as bots

    with messaging.profile_scope(profile, allow_current_alias=False) as home:
        with profile_mutation_fence(home):
            bots.check_target(home, profile, platform)
            return bots.save(home, profile, platform, fields or _BOTS[platform])


@pytest.mark.parametrize(
    "platform,owner",
    [("dingtalk", None), ("wecom", None), ("qqbot", None), ("qqbot", "scanner")],
)
def test_profile_save_and_gateway_sender_authorization(
    homes, monkeypatch, platform, owner, caplog
):
    from gateway.authz_mixin import GatewayAuthorizationMixin

    root, work = homes
    fields = dict(_BOTS[platform])
    if owner:
        fields["allowed_users"] = owner
    monkeypatch.setenv("GATEWAY_ALLOW_ALL_USERS", "true")
    monkeypatch.setenv("QQ_ALLOWED_USERS", "other-profile")
    assert _item(platform).get("qr_available") is True
    assert "qr_available" not in _item(platform, "default")
    generation = _save(platform, fields=fields)
    row = _item(platform)
    assert row["configured"] and row["enabled"] and "qr_available" not in row
    assert row["restart_generation"] == generation
    assert _SECRET not in caplog.text
    assert _SECRET not in (work / "config.yaml").read_text()
    assert _SECRET not in messaging._restart_marker_path(work).read_text()
    assert _SECRET not in os.environ.values()
    assert os.environ["QQ_ALLOWED_USERS"] == "other-profile"
    assert (root / ".env").read_bytes() == b"# retain me\nOTHER_KEY=unrelated"
    assert (work / ".env").read_bytes().startswith((root / ".env").read_bytes())
    with pytest.raises(ValueError):
        _save(platform)

    # Load the saved policy through the gateway under an actual secondary
    # scope, with a deliberately wide-open launch environment.
    token = secret_scope.set_multiplex_context(True)
    try:
        with messaging.profile_scope("work"):
            kind = Platform(platform)
            runner = GatewayAuthorizationMixin()
            runner.config = load_gateway_config(strict=True)
            assert not runner.config.platforms[Platform.SLACK].enabled
            saved = runner.config.platforms[kind]
            assert saved.enabled
            adapter = platform_registry.get(platform).adapter_factory(saved)
            runner._profile_adapters = {"work": {kind: adapter}}
            runner.pairing_store = messaging.pairing_store("work")
            for key, expected in _BOTS[platform].items():
                assert getattr(adapter, "_" + key) == expected
            if platform == "dingtalk":
                message = SimpleNamespace(is_in_at_list=True)
                assert adapter._should_process_message(message, "dm", False, "test")
                assert not adapter._should_process_message(
                    message, "@bot", True, "group"
                )
            else:
                assert not adapter._is_group_allowed("group", "scanner")
                assert adapter._is_dm_intake_allowed("scanner")
                assert adapter._is_dm_intake_allowed("stranger") is (owner is None)

            def allowed(sender):
                return runner._is_user_authorized(
                    SessionSource(
                        platform=kind,
                        profile="work",
                        chat_id=sender,
                        user_id=sender,
                        chat_type="dm",
                    )
                )

            assert not allowed("other-profile")
            assert not allowed("stranger")
            assert allowed("scanner") is bool(owner)
            assert runner._get_unauthorized_dm_behavior(kind, profile="work") == (
                "ignore" if owner else "pair"
            )
            if not owner:
                assert not any(
                    key.endswith("_ALLOWED_USERS") for key in config.load_env()
                )
                assert runner.pairing_store.generate_code(platform, "scanner")
                assert not allowed("scanner")
                pending = messaging.list_messaging_pairings("work")["pending"]
                assert len(pending) == 1 and pending[0]["user_id"] == "scanner"
                assert messaging.approve_messaging_pairing(
                    profile="work",
                    platform=platform,
                    request_id=pending[0]["request_id"],
                    user_id="scanner",
                )["ok"]
                assert allowed("scanner") and not allowed("stranger")
                assert not messaging.pairing_store("default").is_approved(
                    platform, "scanner"
                )
                assert messaging.revoke_messaging_pairing(
                    profile="work",
                    platform=platform,
                    user_id="scanner",
                )["ok"]
                assert not allowed("scanner")
    finally:
        secret_scope.reset_multiplex_context(token)


@pytest.mark.parametrize(
    "platform,path,edit",
    [
        ("dingtalk", ".env", "export DINGTALK_CLIENT_ID=\n"),
        ("dingtalk", ".env", "'DINGTALK_CLIENT_ID'=old\n"),
        ("qqbot", ".env", "QQ_\0APP_ID=12345"),
        ("dingtalk", ".env", "DINGTALK_ALLOWED_USERS=alice\n"),
        ("wecom", ".env", "WECOM_WEBSOCKET_URL=wss://other.invalid\n"),
        ("wecom", ".env", "WECOM_GROUP_POLICY=open\n"),
        ("qqbot", ".env", "QQBOT_HOME_CHANNEL=stale"),
        ("qqbot", ".env", "QQ_GROUP_ALLOWED_USERS=*"),
        ("wecom", ".env", "GATEWAY_ALLOW_ALL_USERS=YES"),
        ("dingtalk", ".env", "GATEWAY_ALLOWED_USERS=alice"),
        ("qqbot", "config.yaml", "gateway: {allow_all_users: true}"),
        ("dingtalk", "config.yaml", "unauthorized_dm_behavior: ignore"),
        ("wecom", "config.yaml", "gateway: {wecom: {websocket_url: old}}"),
        ("wecom", "config.yaml", "platforms: {wecom: {enabled: false}}"),
        ("wecom", "config.yaml", "platforms.wecom: {enabled: false}"),
        ("qqbot", "config.yaml", "gateway: {platforms: {qq: {app_id: old}}}"),
        ("qqbot", "config.yaml", "QQBOT: {extra: {allow_from: ['*']}}"),
        ("dingtalk", "config.yaml", "platforms: {dingtalk-platform: {enabled: false}}"),
        (
            "dingtalk",
            "gateway.json",
            '{"platforms":{"dingtalk":{"extra":{"allowed_users":"*"}}}}',
        ),
        (
            "wecom",
            "gateway_state.json",
            '{"platforms":{"wecom":{"state":"connected"}}}',
        ),
        ("qqbot", "platforms/pairing/qqbot-approved.json", '{"alice":{}}'),
        ("wecom", "pairing/wecom-pending.json", "{}"),
    ],
)
def test_drafts_existing_grants_and_aliases_stay_intact(homes, platform, path, edit):
    _, home = homes
    changed = home / path
    changed.parent.mkdir(parents=True, exist_ok=True)
    changed.write_text(edit)
    assert "qr_available" not in _item(platform)
    with pytest.raises(ValueError):
        _save(platform)
    assert changed.read_text() == edit
    assert _SECRET not in (home / ".env").read_text()


@pytest.mark.parametrize(
    "link",
    [
        ".env",
        "config.yaml",
        "gateway.json",
        "platforms",
        "pairing",
        "platforms/pairing",
    ],
)
def test_linked_settings_and_pairing_are_rejected(homes, link):
    root, home = homes
    path = home / link
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    path.symlink_to(root / link)
    from tui_gateway import bot_onboarding as bots

    with messaging.profile_scope("work"):
        with pytest.raises(ValueError):
            bots.check_target(home, "work", "wecom")
    assert _SECRET not in (root / ".env").read_text()


def test_managed_policy_external_credentials_and_missing_qq_dependency(
    homes, monkeypatch
):
    from tui_gateway import qqbot_onboarding

    monkeypatch.setattr(qqbot_onboarding, "available", lambda: False)
    monkeypatch.setattr(
        config.managed_scope,
        "is_key_managed",
        lambda key: key == "platforms.dingtalk.extra.group_policy",
    )
    monkeypatch.setattr(
        messaging, "get_secret_source_values", lambda home: {"WECOM_SECRET": _SECRET}
    )
    for platform in _BOTS:
        assert "qr_available" not in _item(platform)
        with pytest.raises(ValueError):
            _save(platform)


def test_callback_app_is_a_distinct_channel(homes):
    _, home = homes
    (home / ".env").write_text(
        "WECOM_CALLBACK_CORP_ID=retain\nWECOM_CALLBACK_CORP_SECRET=keep\n"
    )
    assert _item("wecom").get("qr_available")
    assert "qr_available" not in _item("wecom_callback")
    _save("wecom")
    assert "WECOM_CALLBACK_CORP_SECRET=keep" in (home / ".env").read_text()


@pytest.mark.parametrize("profile", ["work", "default"])
@pytest.mark.parametrize("stage", ["policy", "marker", "credentials"])
def test_rollback_after_each_write(homes, monkeypatch, profile, stage):
    from tui_gateway import bot_onboarding as bots

    root, work = homes
    home = work if profile == "work" else root
    messaging._mark_restart_required(home, "slack", None)
    paths = [home / ".env", home / "config.yaml", messaging._restart_marker_path(home)]
    previous = {path: path.read_bytes() for path in paths}
    mode = paths[0].stat().st_mode
    target, method = {
        "policy": (bots, "write_config_key"),
        "marker": (messaging, "_mark_restart_required"),
        "credentials": (bots, "atomic_write_bytes"),
    }[stage]
    write = getattr(target, method)

    def break_after_write(*args, **kwargs):
        write(*args, **kwargs)
        monkeypatch.setattr(target, method, write)
        raise OSError("Injected failure")

    monkeypatch.setattr(target, method, break_after_write)
    with pytest.raises(OSError, match="Injected failure"):
        _save("dingtalk", profile)
    assert previous == {path: path.read_bytes() for path in paths}
    assert paths[0].stat().st_mode == mode
    assert _SECRET not in os.environ.values()
    assert _item("dingtalk", profile).get("qr_available")
    _save("dingtalk", profile)
    assert _SECRET not in os.environ.values()
    with messaging.profile_scope(profile):
        assert config.load_env()["DINGTALK_CLIENT_SECRET"] == _SECRET


def test_failed_hydration_restores_profile_and_secret_scope(homes, monkeypatch):
    from oria_core_cli import env_loader
    from oria_core_constants import get_oria_core_home

    root, _ = homes
    prior = secret_scope.current_secret_scope()

    def fail(home):
        raise RuntimeError("Vault unavailable")

    monkeypatch.setattr(env_loader, "hydrate_profile_secret_sources", fail)
    with pytest.raises(RuntimeError, match="Vault unavailable"):
        with messaging.profile_scope("work"):
            pytest.fail("Entered a failed scope")
    assert get_oria_core_home() == root
    assert secret_scope.current_secret_scope() is prior


@pytest.mark.parametrize(
    "platform,extra",
    [
        ("dingtalk", {"allowed_users": "bot_id"}),
        ("wecom", {"secret": "bad\nWECOM_ALLOW_ALL_USERS=true"}),
        ("qqbot", {"allowed_users": "*"}),
        ("qqbot", {"allowed_users": "scanner,someone"}),
    ],
)
def test_unexpected_or_unsafe_provider_fields_never_written(homes, platform, extra):
    with pytest.raises(ValueError):
        _save(platform, fields={**_BOTS[platform], **extra})
    _, home = homes
    assert (home / ".env").read_text() == "# retain me\nOTHER_KEY=unrelated"
    assert not messaging._restart_marker_path(home).exists()


def test_runtime_error_cannot_echo_a_scoped_vault_value(homes, monkeypatch):
    from agent import desktop_vault

    _, home = homes
    value = "short-private-value"
    monkeypatch.setattr(
        desktop_vault,
        "live_profile_scope",
        lambda home, base, managed: {**base, "WECOM_SECRET": value},
    )
    (home / "gateway_state.json").write_text(
        json.dumps(
            {
                "platforms": {
                    "wecom": {"error_message": "denied " + value},
                }
            }
        )
    )
    channel = _item("wecom")
    assert value not in json.dumps(channel)
    assert "qr_available" not in channel


def test_confirmation_rechecks_the_live_profile_and_consumes_the_session(
    homes, monkeypatch
):
    import threading
    from tui_gateway import messaging_onboarding as setup, server

    _, home = homes
    key = "5" * 32
    ready = threading.Event()

    def complete(session):
        setup._publish(
            session, "ready", identity="wc_fixture", fields=dict(_BOTS["wecom"])
        )
        ready.set()

    monkeypatch.setattr(setup, "_worker", complete)

    def rpc(action):
        response = server.handle_request(
            {
                "id": 1,
                "method": "messaging.onboarding",
                "params": {
                    "profile": "work",
                    "platform": "wecom",
                    "key": key,
                    "action": action,
                },
            }
        )
        assert _SECRET not in json.dumps(response)
        return response

    try:
        assert rpc("start")["result"]["status"] == "starting"
        assert ready.wait(5)
        assert rpc("status")["result"]["identity"] == "wc_fixture"
        assert _SECRET not in (home / ".env").read_text()
        (home / ".env").write_text("WECOM_ALLOWED_USERS=keep\n")
        assert rpc("apply").get("error")
        assert rpc("apply")["result"]["status"] == "expired"
        assert (home / ".env").read_text() == "WECOM_ALLOWED_USERS=keep\n"
    finally:
        if key in setup._sessions:
            setup._forget(setup._sessions[key])
