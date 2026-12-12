"""Prepare the policy-only session edits: session-scope reasoning and the workspace (Move to project).

Both rewrite the frozen LocalSessionPolicy the next turn runs under, re-bound like a model switch
(policy identity covers config/cwd, so its config-secret reference is re-fingerprinted).
"""
import asyncio
import json
from dataclasses import asdict, replace

from oria_core_state_runtime import RuntimeStoreError


def _rebind(authority, prepared, old, policy, **extra):
    from gateway.session_policy import bind_launch_key, launch_key
    from gateway.session_policy_credentials import recover_config_secrets
    secrets = recover_config_secrets(authority, old) if old.config_secret_ref else {}
    policy = bind_launch_key(authority, prepared['snapshot']['receipt']['session_id'], policy,
                             launch_key(authority, old), config_secrets=secrets)
    return dict(prepared, policy=asdict(policy), **extra)


async def prepare_reasoning(authority, live, payload, prepared):
    """``/reasoning <level>`` for this session: the level ``build_policy`` freezes at creation. ``None``
    (``/reasoning reset``) gives the level back to the profile."""
    from gateway.session_policy import pin_reasoning_effort, profile_config, restore_policy, unpin_reasoning
    old = restore_policy(prepared['snapshot']['receipt']['policy'])
    frozen = old.config()
    if payload['effort'] is not None:
        pin_reasoning_effort(frozen, payload['effort'], session=True)
    else:
        # A bypass launch never reads the profile: its reset is the built-in default.
        profile = {} if old.ignore_user_config else await asyncio.to_thread(profile_config, authority)
        unpin_reasoning(frozen, profile)
    return _rebind(authority, prepared, old, replace(old, config_json=json.dumps(frozen)))


async def prepare_workspace(authority, live, payload, prepared):
    """Move to project: execution cwd and TERMINAL_CWD move together (restore_policy's invariant)."""
    import os
    from gateway.session_policy import restore_policy
    from oria_core_constants import translate_cwd_for_wsl_backend
    from tui_gateway import git_probe
    old = restore_policy(prepared['snapshot']['receipt']['policy'])

    def probe():
        # Off-loop: filesystem and project catalogue reads, plus git probes.
        workspace = {}
        if payload.get('workspace_kind') == 'projectless':
            from oria_core_session_workspace import create_managed_projectless_workspace
            try:
                managed = create_managed_projectless_workspace(prepared['snapshot']['receipt']['session_id'])
            except (ValueError, OSError) as exc:
                raise RuntimeStoreError('invalid_params', field='workspace_kind') from exc
            cwd = str(managed.work)
            workspace = {'workspace_kind': 'projectless', 'project_id': None,
                         'projectless_output_directory': str(managed.outputs)}
        else:
            cwd = os.path.abspath(os.path.expanduser(translate_cwd_for_wsl_backend(payload['cwd'])))
            if not os.path.isdir(cwd):
                raise RuntimeStoreError('invalid_params', field='cwd')
            if payload.get('workspace_kind') == 'project':
                from oria_core_constants import profile_name_for_home
                from tui_gateway.server import _build_project_tree
                from tui_gateway.project_tree import _path_key
                profile = profile_name_for_home(authority.profile_id)
                tree, _ = _build_project_tree(authority.db, preview_limit=0, hydrate=False,
                                              session_limit=2000, include_discovered=True, profile=profile)
                if not any(node.get('id') == payload['project_id']
                           and bool(node.get('isAuto')) == payload['project_is_auto']
                           and _path_key(str(node.get('path') or '')) == _path_key(cwd)
                           for node in tree['projects']):
                    raise RuntimeStoreError('invalid_params', field='project_id', detail='project id/path mismatch')
                workspace = {'workspace_kind': 'project', 'project_id': payload['project_id'],
                             'projectless_output_directory': None}
        return cwd, git_probe.branch(cwd), git_probe.common_repo_root(cwd), workspace
    cwd, branch, root, workspace = await asyncio.to_thread(probe)
    terminal = json.loads(old.terminal_json)
    terminal['TERMINAL_CWD'] = cwd
    policy = replace(old, cwd=cwd, terminal_json=json.dumps(terminal))
    return _rebind(authority, prepared, old, policy, git={'branch': branch, 'root': root}, workspace=workspace)


async def prepare_edit_policy(authority, live, payload, prepared):
    """Main's ACP modes (Default / Accept Edits / Don't Ask) as the session's frozen edit approval
    policy. Only an ACP session's edits ask an editor; selecting the current policy writes nothing."""
    from gateway.session_policy import restore_policy
    old = restore_policy(prepared['snapshot']['receipt']['policy'])
    if old.source != 'acp':
        raise RuntimeStoreError('invalid_params', field='payload.policy',
                                detail='only an ACP session has an editor edit approval policy')
    if old.edit_approval_policy == payload['policy']:
        return {'status': 'noop', 'edit_approval_policy': old.edit_approval_policy}
    return _rebind(authority, prepared, old, replace(old, edit_approval_policy=payload['policy']))


PREPARE = {'reasoning': prepare_reasoning, 'workspace': prepare_workspace, 'edit_policy': prepare_edit_policy}
