"""Declarative mini-app plugin surface.

A mini-app is a Python package directly under ``backend/`` that ships a
``plugin.py`` module exposing a module-level ``PLUGIN``. Discovery walks the
filesystem, so adding an app never edits the registry, ``main.py``, the runtime
or the chat route: dropping the package in makes its manifest, store, HTTP
router, launch endpoint, handoff builder and error mappings available to every
consumer.
"""

from __future__ import annotations

import importlib
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import APIRouter

from .models import AppManifest

BACKEND_DIR = Path(__file__).resolve().parents[1]

# A handoff builder turns one persisted state version into the structured
# result that the runtime posts back into the conversation.
HandoffBuilder = Callable[[Any, Any, str, Any], dict[str, Any]]


@dataclass(frozen=True)
class AppPlugin:
    """Everything the platform needs from one mini-app package."""

    manifest: Callable[[], AppManifest]
    store: type
    router: APIRouter
    launch_endpoint: str
    handoff: HandoffBuilder
    not_found_errors: tuple[type[Exception], ...] = ()
    conflict_errors: tuple[type[Exception], ...] = ()
    invalid_action_errors: tuple[type[Exception], ...] = ()

    @property
    def app_id(self) -> str:
        return self.manifest().app_id

    @property
    def title(self) -> str:
        return self.manifest().title

    def validate(self) -> AppManifest:
        """Validate the manifest and fail loudly on a half-configured plugin."""

        return AppManifest.model_validate(self.manifest().model_dump(mode="python"))


def _plugin_modules(root: Path) -> Iterable[Path]:
    for entry in sorted(root.iterdir(), key=lambda path: path.name):
        if entry.is_dir() and (entry / "plugin.py").is_file():
            yield entry


def discover_plugins(root: Path | None = None) -> tuple[AppPlugin, ...]:
    """Import every ``*/plugin.py`` package and return validated plugins.

    Duplicate app ids and broken manifests fail at startup rather than at the
    first request.
    """

    base = BACKEND_DIR if root is None else Path(root)
    plugins: list[AppPlugin] = []
    seen: dict[str, str] = {}
    for package in _plugin_modules(base):
        module = importlib.import_module(f"{package.name}.plugin")
        plugin = getattr(module, "PLUGIN", None)
        # Duck-typed on purpose: the same file may be imported as both
        # ``registry.plugins`` and ``backend.registry.plugins`` (tests and
        # uvicorn add the backend directory to ``sys.path`` differently), so an
        # ``isinstance`` check would reject a perfectly valid plugin.
        if plugin is None or not callable(getattr(plugin, "manifest", None)):
            raise TypeError(f"{package.name}/plugin.py must export PLUGIN as AppPlugin")
        app_id = plugin.validate().app_id
        if app_id in seen:
            raise ValueError(f"Duplicate app_id '{app_id}' in {seen[app_id]} and {package.name}")
        seen[app_id] = package.name
        plugins.append(plugin)

    if not plugins:
        raise RuntimeError("No mini-app plugins were discovered")
    return tuple(sorted(plugins, key=lambda plugin: plugin.app_id))


@lru_cache(maxsize=1)
def plugin_catalog() -> tuple[AppPlugin, ...]:
    """Discover plugins once per process (tests can call ``cache_clear``)."""

    return discover_plugins()


def active_plugins() -> tuple[AppPlugin, ...]:
    return plugin_catalog()


def find_plugin(app_id: str | None) -> AppPlugin | None:
    if not app_id:
        return None
    return {plugin.app_id: plugin for plugin in active_plugins()}.get(app_id)


def app_titles() -> dict[str, str]:
    return {plugin.app_id: plugin.title for plugin in active_plugins()}


def store_classes() -> dict[str, type]:
    return {plugin.app_id: plugin.store for plugin in active_plugins()}


def launch_endpoints() -> dict[str, str]:
    return {plugin.app_id: plugin.launch_endpoint for plugin in active_plugins()}


def error_groups() -> Mapping[str, tuple[type[Exception], ...]]:
    """Union of app-specific exception classes by HTTP outcome."""

    def collect(attribute: str) -> tuple[type[Exception], ...]:
        found: list[type[Exception]] = []
        for plugin in active_plugins():
            for exc_type in getattr(plugin, attribute):
                if exc_type not in found:
                    found.append(exc_type)
        return tuple(found)

    return {
        "not_found": collect("not_found_errors"),
        "conflict": collect("conflict_errors"),
        "invalid_action": collect("invalid_action_errors"),
    }


__all__ = [
    "AppPlugin",
    "HandoffBuilder",
    "active_plugins",
    "app_titles",
    "discover_plugins",
    "error_groups",
    "find_plugin",
    "launch_endpoints",
    "plugin_catalog",
    "store_classes",
]
