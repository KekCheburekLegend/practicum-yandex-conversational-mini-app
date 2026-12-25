"""Research Board plugin registration.

Discovery finds this module automatically; the platform reads every launch
detail from here instead of a central hard-coded table.
"""

from __future__ import annotations

from registry.plugins import AppPlugin
from research_board.app import router
from research_board.board import InvalidAction
from research_board.handoff import build_result
from research_board.manifest import manifest
from research_board.storage import BoardStore, Conflict, NotFound

PLUGIN = AppPlugin(
    manifest=manifest,
    store=BoardStore,
    router=router,
    launch_endpoint="/api/research-board/sessions",
    handoff=build_result,
    not_found_errors=(NotFound,),
    conflict_errors=(Conflict,),
    invalid_action_errors=(InvalidAction,),
)

__all__ = ["PLUGIN"]
