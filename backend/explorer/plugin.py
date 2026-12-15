"""Data Explorer plugin registration.

Discovery finds this module automatically; the platform reads every launch
detail from here instead of a central hard-coded table.
"""

from __future__ import annotations

from core.base_storage import StoreConflict, StoreNotFound
from explorer.app import router
from explorer.handoff import build_result
from explorer.manifest import manifest
from explorer.storage import ExplorerStore
from registry.plugins import AppPlugin

PLUGIN = AppPlugin(
    manifest=manifest,
    store=ExplorerStore,
    router=router,
    launch_endpoint="/api/data-explorer/sessions",
    handoff=build_result,
    not_found_errors=(StoreNotFound,),
    conflict_errors=(StoreConflict,),
)

__all__ = ["PLUGIN"]
