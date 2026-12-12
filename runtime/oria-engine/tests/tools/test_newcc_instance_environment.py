"""Instance discovery identity must survive filtered MCP and worker environments."""
from oria_core_constants import get_default_oria_core_root, set_oria_core_home_override, reset_oria_core_home_override
from tools.mcp_tool_config import _build_safe_env
from tools.environments.local import served_profile_child_env


def test_mcp_and_profile_worker_keep_instance_lock_root(tmp_path, monkeypatch):
    root = tmp_path / 'newcc' / 'hermes'
    profile = root / 'profiles' / 'qa'
    profile.mkdir(parents=True)
    locks = tmp_path / 'newcc' / 'hermes-control' / 'gateway-locks'
    monkeypatch.setenv('ORIA_CORE_HOME', str(root))
    monkeypatch.setenv('ORIA_CORE_GATEWAY_LOCK_DIR', str(locks))
    token = set_oria_core_home_override(str(profile))
    try:
        env = _build_safe_env(None)
        assert env['ORIA_CORE_HOME'] == str(profile)
        assert env.get('ORIA_CORE_GATEWAY_LOCK_DIR') == str(locks)
        worker = served_profile_child_env()
        assert worker['ORIA_CORE_HOME'] == str(profile)
        assert worker['ORIA_CORE_GATEWAY_LOCK_DIR'] == str(locks)
        assert get_default_oria_core_root(home=profile) == root
    finally:
        reset_oria_core_home_override(token)
