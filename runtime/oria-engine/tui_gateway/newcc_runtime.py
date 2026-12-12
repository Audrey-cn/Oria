"""Install NewCC topic extensions through the upstream namespace binding seam."""
import types
from .method_ctx import bind_module, rebind
from . import newcc_authority, newcc_model, newcc_queue, newcc_archive, newcc_lifecycle, newcc_prompts, oria_composer


def register(server):
    server._newcc_native_method_names = frozenset(server._methods)
    server._LONG_HANDLERS = server._LONG_HANDLERS | frozenset({'composer.rewrite', 'complete.path', 'billing.state', 'session.handoff.prepare', 'session.semantic_archive.export_source', 'model.disconnect', 'llm.oneshot', 'projects.for_cwd', 'pet.hatch', 'messaging.platforms.list', 'profiles.describe', 'billing.step_up', 'subscription.resume', 'process.list', 'model.provider.test', 'wake.start', 'session.handoff.reconcile', 'complete.slash', 'learning.frames', 'session.handoff.tombstone', 'voice.toggle', 'session.list', 'session.semantic_archive.purge_source', 'model.options', 'setup.runtime_check', 'mcp.servers.test', 'reload.mcp', 'projects.record_repos', 'session.usage', 'model.session.repair', 'wake.status', 'session.resume', 'profiles.set_asset', 'session.semantic_archive.search', 'browser.manage', 'pet.gallery', 'pet.select', 'image.generate', 'session.branch', 'subscription.preview', 'session.semantic_archive.purge_due', 'pet.info', 'session.compress', 'cli.exec', 'profiles.get_asset', 'profiles.create', 'projects.discover_repos', 'projects.tree', 'model.auth.status', 'session.workspace.move', 'profiles.list', 'subscription.change', 'model.custom.test', 'pet.generate', 'model.auth.cancel', 'model.auth.complete', 'pet.thumb', 'model.save_key', 'skills.manage', 'setup.status', 'shell.exec', 'plugins.manage', 'model.auth.start', 'mcp.servers.oauth.start', 'subscription.upgrade', 'session.handoff.rollback', 'session.active_list', 'session.semantic_archive.create', 'pet.cells', 'voice.tts', 'slash.exec', 'projects.project_sessions', 'subscription.state', 'session.handoff.commit', 'usage.bars', 'profiles.configure', 'voice.record'})
    for module in (newcc_authority, newcc_model, newcc_queue, newcc_archive, newcc_lifecycle, newcc_prompts, oria_composer):
        namespace = vars(module)
        for name, value in list(namespace.items()):
            if isinstance(value, types.ModuleType):
                vars(server).setdefault(name, value)
            elif isinstance(value, types.FunctionType) and value.__module__ != module.__name__:
                vars(server).setdefault(name, value)
        for name, value in list(namespace.items()):
            previous = vars(server).get(name)
            if isinstance(value, types.FunctionType) and value.__module__ == module.__name__ and previous is not None:
                alias = "_newcc_upstream" + (name if name.startswith("_") else "_" + name)
                vars(server)[alias] = previous
                if isinstance(previous, types.FunctionType):
                    previous.__dict__.pop("_oria_core_split_module", None)
        if "_profile_scoped" in namespace:
            server._profile_scoped = rebind(namespace["_profile_scoped"], vars(server))
        bind_module(namespace, server)

    server._install_newcc_resume_metadata()
    server._install_oria_composer()
    from . import newcc_profiles
    newcc_profiles.register(server)
