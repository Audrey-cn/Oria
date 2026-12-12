"""Transaction seam for target gateway tests that exercise projection, not client construction."""
from types import SimpleNamespace


def stub_runtime_install(monkeypatch, *, persist_global=False):
    state = {}
    def execute(agent, route, **kwargs):
        if persist_global and kwargs["scope"] == "global":
            from oria_core_cli.model_runtime_transaction import (_read_exact_config,
                model_runtime_config_revision, commit_global_model_route)
            commit_global_model_route(profile_home=kwargs["profile_home"], route=route,
                expected_revision=model_runtime_config_revision(_read_exact_config(kwargs["profile_home"])))
        previous = None
        if agent is not None:
            state["previous"] = {name: getattr(agent, name, None) for name in
                                 ("model", "provider", "api_key", "base_url", "api_mode")}
            if kwargs.get("retain_previous"):
                from agent.model_runtime import PreviousRuntimeHandle
                previous = PreviousRuntimeHandle("isolated-install-fixture", 0)
            agent.switch_model(new_model=route.model, new_provider=route.provider,
                               api_key=route.api_key, base_url=route.base_url, api_mode=route.api_mode)
            for name in ("model", "provider", "api_key", "base_url", "api_mode"):
                setattr(agent, name, getattr(route, name))
        return SimpleNamespace(status="committed" if kwargs["scope"] == "global" else "session_only",
                               route=route, previous_runtime=previous, error_message="")
    monkeypatch.setattr("oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute)
    monkeypatch.setattr("oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
                        lambda _agent, _outcome, publish: (publish() or True))
    return state
