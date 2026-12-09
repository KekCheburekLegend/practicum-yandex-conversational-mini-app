"""Built-in app manifests and the in-memory manifest registry."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from .models import AppManifest

DATA_EXPLORER = "data-explorer"
PROJECT_PLANNER = "project-planner"
RESEARCH_BOARD = "research-board"

APP_VERSION = "1.0.0"
STATE_SCHEMA_VERSION = "1.0"


def _data_explorer_manifest() -> AppManifest:
    return AppManifest(
        app_id=DATA_EXPLORER,
        version=APP_VERSION,
        title="Data Explorer",
        description=(
            "Анализ учебного CSV/JSON: таблица и dashboard, фильтры, группировка "
            "и what-if без изменения исходных данных."
        ),
        intents=[
            "analyze_dataset",
            "upload_csv_json",
            "filter_and_group",
            "what_if",
            "build_dashboard",
            "dataset_summary",
        ],
        input_schema={
            "type": "object",
            "properties": {
                "conversation_id": {"type": "string", "minLength": 1},
                "dataset": {
                    "type": "object",
                    "properties": {
                        "filename": {"type": "string", "minLength": 1},
                        "content_type": {"type": "string"},
                        "sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
                    },
                    "required": ["filename"],
                    "additionalProperties": False,
                },
                "fixture": {"type": "string", "enum": ["sales.csv", "sales.json"]},
            },
            "anyOf": [{"required": ["dataset"]}, {"required": ["fixture"]}],
            "additionalProperties": False,
        },
        output_schema={
            "type": "object",
            "properties": {
                "state": {"type": "object"},
                "data": {
                    "type": "object",
                    "properties": {
                        "columns": {"type": "array"},
                        "rows": {"type": "array"},
                    },
                    "required": ["columns", "rows"],
                },
                "ui_schema": {"type": "object"},
            },
            "required": ["state", "data", "ui_schema"],
            "additionalProperties": False,
        },
        allowed_actions=["save_configuration"],
        critical_actions=[],
        state_schema_version=STATE_SCHEMA_VERSION,
    )


def _project_planner_manifest() -> AppManifest:
    return AppManifest(
        app_id=PROJECT_PLANNER,
        version=APP_VERSION,
        title="Project Planner",
        description=(
            "Планирование проекта: задачи, зависимости и дедлайны с автоматическим "
            "пересчётом расписания и поиском конфликтов."
        ),
        intents=[
            "build_schedule",
            "edit_schedule",
            "manage_dependencies",
            "set_deadline",
            "detect_conflicts",
            "bulk_reschedule",
            "export_plan",
        ],
        input_schema={
            "type": "object",
            "properties": {
                "conversation_id": {"type": "string", "minLength": 1},
                "input": {
                    "oneOf": [
                        {
                            "type": "object",
                            "properties": {
                                "kind": {"const": "fixture"},
                                "fixture": {
                                    "type": "string",
                                    "enum": ["web-release", "sprint-clean"],
                                },
                            },
                            "required": ["kind", "fixture"],
                            "additionalProperties": False,
                        },
                        {
                            "type": "object",
                            "properties": {
                                "kind": {"const": "structured"},
                                "plan": {"type": "object"},
                            },
                            "required": ["kind", "plan"],
                            "additionalProperties": False,
                        },
                    ]
                },
            },
            "required": ["conversation_id", "input"],
            "additionalProperties": False,
        },
        output_schema={
            "type": "object",
            "properties": {
                "state": {"type": "object"},
                "ui_schema": {"type": "object"},
                "handoff": {
                    "type": "object",
                    "properties": {
                        "plan": {"type": "object"},
                        "conflicts": {"type": "array"},
                        "critical_path": {"type": "array"},
                    },
                },
            },
            "required": ["state", "ui_schema"],
            "additionalProperties": False,
        },
        allowed_actions=[
            "add_task",
            "update_task",
            "delete_task",
            "add_dependency",
            "set_deadline",
            "bulk_shift_durations",
            "export",
        ],
        critical_actions=["delete_task", "bulk_shift_durations", "export"],
        state_schema_version=STATE_SCHEMA_VERSION,
    )


def _research_board_manifest() -> AppManifest:
    return AppManifest(
        app_id=RESEARCH_BOARD,
        version=APP_VERSION,
        title="Research Board",
        description=(
            "Доска исследования: утверждения, источники и evidence со связями, "
            "подсветкой противоречий и разрешением конфликтов."
        ),
        intents=[
            "research_claims",
            "collect_sources",
            "link_evidence",
            "detect_contradictions",
            "resolve_contradictions",
            "export_board",
        ],
        input_schema={
            "type": "object",
            "properties": {
                "conversation_id": {"type": "string", "minLength": 1},
                "input": {
                    "oneOf": [
                        {
                            "type": "object",
                            "properties": {
                                "kind": {"const": "fixture"},
                                "fixture": {"type": "string", "enum": ["urban-trees"]},
                            },
                            "required": ["kind", "fixture"],
                            "additionalProperties": False,
                        },
                        {
                            "type": "object",
                            "properties": {
                                "kind": {"const": "structured"},
                                "board": {"type": "object"},
                            },
                            "required": ["kind", "board"],
                            "additionalProperties": False,
                        },
                    ]
                },
            },
            "required": ["conversation_id", "input"],
            "additionalProperties": False,
        },
        output_schema={
            "type": "object",
            "properties": {
                "state": {"type": "object"},
                "ui_schema": {"type": "object"},
                "handoff": {
                    "type": "object",
                    "properties": {
                        "board": {"type": "object"},
                        "unresolved_contradictions": {"type": "array"},
                        "unsupported_claims": {"type": "array"},
                    },
                },
            },
            "required": ["state", "ui_schema"],
            "additionalProperties": False,
        },
        allowed_actions=[
            "add_claim",
            "update_claim",
            "add_source",
            "add_evidence",
            "add_link",
            "remove_link",
            "set_resolution",
            "delete_claim",
            "bulk_delete_links",
            "export",
        ],
        critical_actions=["delete_claim", "bulk_delete_links", "export"],
        state_schema_version=STATE_SCHEMA_VERSION,
    )


MANIFEST_FACTORIES = (
    _data_explorer_manifest,
    _project_planner_manifest,
    _research_board_manifest,
)


def default_manifests() -> list[AppManifest]:
    """Return freshly validated manifests for all mandatory MVP apps."""

    return [factory() for factory in MANIFEST_FACTORIES]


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
        if isinstance(manifest, AppManifest):
            return AppManifest.model_validate(manifest.model_dump(mode="python"))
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
    "DATA_EXPLORER",
    "MANIFEST_FACTORIES",
    "PROJECT_PLANNER",
    "RESEARCH_BOARD",
    "STATE_SCHEMA_VERSION",
    "Registry",
    "build_registry",
    "default_manifests",
]
