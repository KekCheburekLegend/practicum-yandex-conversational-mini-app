"""Shared contracts for app manifests and versioned state envelopes.

These models are the transport-level contract between the chat shell, the
router, and mini-app runtimes.  They are deliberately strict: unknown fields
are rejected and identifiers must be URL-safe.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StringConstraints,
    field_validator,
    model_validator,
)

APP_ID_PATTERN = r"^[a-z0-9-]+$"
APP_VERSION_PATTERN = r"^[0-9]+(?:\.[0-9]+){1,2}(?:[-+][0-9A-Za-z.-]+)?$"
STATE_SCHEMA_VERSION_PATTERN = r"^[0-9]+(?:\.[0-9]+){1,2}$"
SESSION_ID_PATTERN = r"^[A-Za-z0-9._~-]+$"
ACTION_NAME_PATTERN = r"^[a-z][a-z0-9_]{0,63}$"

AppId = Annotated[
    str,
    StringConstraints(
        min_length=1,
        max_length=64,
        pattern=APP_ID_PATTERN,
    ),
]
AppVersion = Annotated[
    str,
    StringConstraints(
        min_length=1,
        max_length=32,
        pattern=APP_VERSION_PATTERN,
    ),
]
StateSchemaVersion = Annotated[
    str,
    StringConstraints(
        min_length=1,
        max_length=32,
        pattern=STATE_SCHEMA_VERSION_PATTERN,
    ),
]
SessionId = Annotated[
    str,
    StringConstraints(
        min_length=1,
        max_length=128,
        pattern=SESSION_ID_PATTERN,
    ),
]
ActionName = Annotated[
    str,
    StringConstraints(
        min_length=1,
        max_length=64,
        pattern=ACTION_NAME_PATTERN,
    ),
]
Intent = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=128,
    ),
]
Title = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=128,
    ),
]
Description = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=2000,
    ),
]


class ContractModel(BaseModel):
    """Base model with strict, closed-world validation."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class AppManifest(ContractModel):
    """Immutable description of a mini-app exposed by the platform."""

    app_id: AppId
    version: AppVersion
    title: Title
    description: Description
    intents: list[Intent] = Field(min_length=1, max_length=50)
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    allowed_actions: list[ActionName] = Field(max_length=100)
    critical_actions: list[ActionName] = Field(max_length=100)
    state_schema_version: StateSchemaVersion
    is_active: StrictBool = True

    @field_validator("intents", "allowed_actions", "critical_actions")
    @classmethod
    def unique_items(cls, value: list[str], info) -> list[str]:
        if len(value) != len(set(value)):
            raise ValueError(f"{info.field_name} must not contain duplicates")
        return value

    @model_validator(mode="after")
    def critical_actions_must_be_allowed(self) -> Self:
        unknown = set(self.critical_actions) - set(self.allowed_actions)
        if unknown:
            names = ", ".join(sorted(unknown))
            raise ValueError(f"critical_actions must be a subset of allowed_actions: {names}")
        return self


class AppManifestSummary(ContractModel):
    """Compact manifest representation used by the app-picker endpoint."""

    app_id: AppId
    version: AppVersion
    title: Title
    description: Description
    intents: list[Intent]
    allowed_actions: list[ActionName]
    critical_actions: list[ActionName]
    state_schema_version: StateSchemaVersion

    @classmethod
    def from_manifest(cls, manifest: AppManifest) -> Self:
        return cls(
            app_id=manifest.app_id,
            version=manifest.version,
            title=manifest.title,
            description=manifest.description,
            intents=manifest.intents,
            allowed_actions=manifest.allowed_actions,
            critical_actions=manifest.critical_actions,
            state_schema_version=manifest.state_schema_version,
        )


class AppManifestList(ContractModel):
    """Response body of ``GET /api/v1/apps``."""

    apps: list[AppManifestSummary]


class VersionedStateEnvelope(ContractModel):
    """Versioned state handed between a mini-app and the chat shell."""

    session_id: SessionId
    app_id: AppId
    app_version: AppVersion
    state_schema_version: StateSchemaVersion
    state_version: Annotated[StrictInt, Field(ge=1)]
    payload: dict[str, Any]
    updated_at: datetime
