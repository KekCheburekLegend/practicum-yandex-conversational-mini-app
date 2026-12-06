"""HTTP API for discovering mini-app manifests."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from .catalog import Registry, build_registry
from .models import AppManifest, AppManifestList, AppManifestSummary

router = APIRouter(prefix="/api/v1/apps", tags=["Registry"])

# Built eagerly so an invalid built-in manifest fails application startup.
DEFAULT_REGISTRY: Registry = build_registry()


def get_registry() -> Registry:
    return DEFAULT_REGISTRY


RegistryDep = Annotated[Registry, Depends(get_registry)]


@router.get("", response_model=AppManifestList)
async def list_apps(registry: RegistryDep) -> AppManifestList:
    """List compact manifests for the Chat Shell app picker."""

    return AppManifestList(
        apps=[AppManifestSummary.from_manifest(manifest) for manifest in registry.list()]
    )


@router.get("/{app_id}", response_model=AppManifest)
async def get_app(app_id: str, registry: RegistryDep) -> AppManifest:
    """Return the full manifest of one app or 404 when it is not registered."""

    manifest = registry.get(app_id)
    if manifest is None:
        raise HTTPException(status_code=404, detail=f"Приложение '{app_id}' не найдено")
    return manifest
