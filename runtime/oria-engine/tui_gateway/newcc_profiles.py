"""Extend the native Profile editor using its exact scope and canonical config writer."""

_EFFORTS = frozenset(('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'))


def _profile_effort(config):
    from oria_core_constants import resolve_reasoning_config
    resolved = resolve_reasoning_config(config)
    if not resolved:
        return None
    if resolved.get('enabled') is False:
        return 'none'
    value = resolved.get('effort')
    return value if isinstance(value, str) and value in _EFFORTS else None


def register(server):
    describe = server._methods['profiles.describe']
    configure = server._methods['profiles.configure']

    def describe_with_reasoning(rid, params):
        receipt = describe(rid, params)
        if 'result' not in receipt:
            return receipt
        _name, profile_dir, error = server._resolve_profile(rid, params)
        if error is not None:
            return error
        with server._oria_core_home_scope(profile_dir):
            from oria_core_cli.config import load_config_readonly
            receipt['result']['reasoning_effort'] = _profile_effort(load_config_readonly() or {})
        return receipt

    def configure_with_reasoning(rid, params):
        effort = params.get('reasoning_effort')
        if effort is not None and (not isinstance(effort, str) or effort not in _EFFORTS):
            return server._err(rid, 4065, 'Unsupported reasoning effort')
        receipt = configure(rid, {key: value for key, value in params.items() if key != 'reasoning_effort'})
        if effort is None or 'result' not in receipt or receipt['result'].get('confirm_required'):
            return receipt
        _name, profile_dir, error = server._resolve_profile(rid, params)
        if error is not None:
            return error
        try:
            from oria_core_provider_reference import provider_reference_fence
            with server._oria_core_home_scope(profile_dir), provider_reference_fence(profile_dir):
                from oria_core_cli.config import atomic_config_write, require_readable_config_before_write, load_config_readonly
                path = profile_dir / 'config.yaml'
                config = require_readable_config_before_write(path)
                agent = config.get('agent')
                config['agent'] = {**(agent if isinstance(agent, dict) else {}), 'reasoning_effort': effort}
                from oria_core_constants import resolve_per_model_reasoning_effort
                model_cfg = config.get('model')
                model = (model_cfg.get('default') or model_cfg.get('model') or '') if isinstance(model_cfg, dict) else model_cfg
                overrides = config['agent'].get('reasoning_overrides')
                # An explicit current-model pin outranks the Profile default. Update only
                # that route, retaining every other model's independently chosen effort.
                if isinstance(model, str) and resolve_per_model_reasoning_effort(model, overrides) is not None:
                    config['agent']['reasoning_overrides'] = {**overrides, model: effort}
                atomic_config_write(path, config)
                landed = _profile_effort(load_config_readonly() or {}) == effort
        except Exception as cause:
            return server._err(rid, 5064, str(cause))
        receipt['result']['applied']['reasoning'] = landed
        receipt['result']['ok'] = receipt['result']['ok'] and landed
        return receipt

    server._methods['profiles.describe'] = describe_with_reasoning
    server._methods['profiles.configure'] = configure_with_reasoning
