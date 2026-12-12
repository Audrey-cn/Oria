"""``oria-core console`` subcommand parser."""

from __future__ import annotations

from typing import Callable


def build_console_parser(subparsers, *, cmd_console: Callable) -> None:
    """Attach the safe Hermes Console REPL subcommand."""
    console_parser = subparsers.add_parser(
        "console", help="Open the safe Oria Core command console",
        description="Open a curated Oria Core command REPL. This is not a raw shell and "
            "does not expose the full Oria Core CLI.")
    console_parser.set_defaults(func=cmd_console)
