"""Project Planner plugin registration.

Discovery finds this module automatically; the platform reads every launch
detail from here instead of a central hard-coded table.
"""

from __future__ import annotations

from project_planner.app import router
from project_planner.handoff import build_result
from project_planner.manifest import manifest
from project_planner.planner import InvalidAction
from project_planner.storage import Conflict, NotFound, PlanStore
from registry.plugins import AppPlugin

PLUGIN = AppPlugin(
    manifest=manifest,
    store=PlanStore,
    router=router,
    launch_endpoint="/api/project-planner/sessions",
    handoff=build_result,
    not_found_errors=(NotFound,),
    conflict_errors=(Conflict,),
    invalid_action_errors=(InvalidAction,),
)

__all__ = ["PLUGIN"]
