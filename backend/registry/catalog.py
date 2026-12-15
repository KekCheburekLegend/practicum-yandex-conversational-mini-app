"""In-memory manifest registry.

App manifests live with their app package (see ``backend/registry/plugins.py``
and every ``<app>/plugin.py``). This module only validates and stores them, so
adding an app never edits it.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from .models import AppManifest
from .version import APP_VERSION, STATE_SCHEMA_VERSION


def default_manifests() -> list[AppManifest]:
    """Return freshly validated manifests for all active mini-apps."""

    from .plugins import plugin_catalog

    return [plugin.validate() for plugin in plugin_catalog()]


class Registry:
    """In-memory registry keyed by ``app_id``.

    Manifests are revalidated on registration so callers cannot smuggle in an
    object built with ``model_construct`` or mutate a manifest after the fact.
    """

    def __init__(self, manifests: Iterable[AppManifest | Mapping[str, Any]] = ()) -> None:
        self._apps: dict[str, AppManifest] = {}
        for manifest in manifests:
            self.register(manifest)

    @staticmethod
    def _validate(manifest: AppManifest | Mapping[str, Any]) -> AppManifest:
        # The same model can arrive from ``registry.models`` or
        # ``backend.registry.models`` (both import paths exist), so accept any
        # pydantic model instead of relying on ``isinstance``.
        dump = getattr(manifest, "model_dump", None)
        if callable(dump):
            return AppManifest.model_validate(dump(mode="python"))
        return AppManifest.model_validate(manifest)

    def register(self, manifest: AppManifest | Mapping[str, Any]) -> AppManifest:
        """Validate and add a manifest; duplicate ``app_id`` values are rejected."""

        validated = self._validate(manifest)
        if validated.app_id in self._apps:
            raise ValueError(f"Duplicate app_id: {validated.app_id}")
        self._apps[validated.app_id] = validated
        return validated

    def get(self, app_id: str) -> AppManifest | None:
        return self._apps.get(app_id)

    def list(self) -> list[AppManifest]:
        return list(self._apps.values())

    def validate_all(self) -> bool:
        """Revalidate every stored manifest and guarantee unique app ids."""

        seen: set[str] = set()
        for app_id, manifest in self._apps.items():
            validated = self._validate(manifest)
            if validated.app_id != app_id:
                raise ValueError(
                    f"Registry key {app_id!r} does not match manifest app_id {validated.app_id!r}"
                )
            if app_id in seen:
                raise ValueError(f"Duplicate app_id: {app_id}")
            seen.add(app_id)
        return True

    def __len__(self) -> int:
        return len(self._apps)

    def __contains__(self, app_id: object) -> bool:
        return app_id in self._apps


def build_registry(manifests: Iterable[AppManifest | Mapping[str, Any]] | None = None) -> Registry:
    """Build a validated registry with the default apps or supplied manifests."""

    registry = Registry(manifests if manifests is not None else default_manifests())
    registry.validate_all()
    return registry


__all__ = [
    "APP_VERSION",
    "STATE_SCHEMA_VERSION",
    "Registry",
    "build_registry",
    "default_manifests",
]
