"""A named current profile and the HTTP current alias address different owners."""
from oria_core_cli import profiles, web_server_gateway


def test_exact_current_restarts_its_serving_multiplexer(monkeypatch, tmp_path):
    monkeypatch.setattr(profiles, 'get_profile_dir', lambda name: tmp_path / name)
    monkeypatch.setattr(web_server_gateway, '_profile_is_multiplexed', lambda name: name == 'current')
    monkeypatch.setattr(web_server_gateway, '_has_own_gateway', lambda path: False)
    assert web_server_gateway._gateway_subcommand('current', 'restart', exact_profile=True) == ['-p', 'default', 'gateway', 'restart']


def test_exact_current_keeps_its_own_gateway_owner(monkeypatch, tmp_path):
    monkeypatch.setattr(profiles, 'get_profile_dir', lambda name: tmp_path / name)
    monkeypatch.setattr(web_server_gateway, '_profile_is_multiplexed', lambda name: True)
    monkeypatch.setattr(web_server_gateway, '_has_own_gateway', lambda path: True)
    assert web_server_gateway._gateway_subcommand('current', 'restart', exact_profile=True) == ['-p', 'current', 'gateway', 'restart']


def test_http_current_alias_still_uses_its_ambient_home():
    assert web_server_gateway._gateway_subcommand('current', 'restart') == ['gateway', 'restart']
