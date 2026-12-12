"""Terminal backend self-healing helpers.

This package hosts the terminal-side recovery pieces that are not tied to one adapter: the
process-wide registry of in-flight foreground commands (``environment_foreground``), the post-kill
survivor verification for ``ProcessRegistry`` (``process_registry_termination``), and the in-memory
secret handoff that keeps exported secrets out of the session snapshot (``local_secret_handoff``).
"""
