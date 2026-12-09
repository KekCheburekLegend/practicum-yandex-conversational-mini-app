"""Agent-facing action schemas derived from the mini-app contracts.

The Registry keeps a compact list of action names.  The AI collaborator needs
full JSON Schemas, so this module builds them from the same Pydantic models the
mini-app APIs validate.  That keeps tool calling in sync with the real API:
an action that the model can call is always an action the app can apply.

Data Explorer is the exception: its agent operations (``set_filter`` and
friends) are translated into configuration updates by ``api.agents`` rather
than being Pydantic action models, so their schemas are declared explicitly.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel

from explorer.models import Configuration
from project_planner.model import (
    AddDependency,
    BulkShiftDurations,
    DeleteTask,
    ExportPlan,
    RemoveDependency,
    SetDeadline,
    TaskAction,
)
from registry.models import AppManifest
from research_board.models import (
    AddLink,
    BulkDeleteLinks,
    ClaimAction,
    DeleteClaim,
    EvidenceAction,
    Export as BoardExport,
    RemoveLink,
    SetResolution,
    SourceAction,
)

BASE_PATHS = {
    "data-explorer": "/api/data-explorer/sessions",
    "project-planner": "/api/project-planner/sessions",
    "research-board": "/api/research-board/sessions",
}


@dataclass(frozen=True)
class ActionSpec:
    name: str
    description: str
    model: type[BaseModel] | None = None
    schema: dict[str, Any] | None = field(default=None)
    critical: bool = False


def _resolve_refs(value: Any, root: dict[str, Any]) -> Any:
    """Inline local ``$defs`` references so providers receive a flat schema."""

    if isinstance(value, dict):
        if "$ref" in value:
            ref = value["$ref"]
            if isinstance(ref, str) and ref.startswith("#/$defs/"):
                name = ref.rsplit("/", 1)[-1]
                target = (root.get("$defs") or {}).get(name)
                if target is not None:
                    return _resolve_refs(copy.deepcopy(target), root)
        return {
            key: _resolve_refs(child, root)
            for key, child in value.items()
            if key != "$defs"
        }
    if isinstance(value, list):
        return [_resolve_refs(item, root) for item in value]
    return value


def _model_schema(model: type[BaseModel], action_name: str) -> dict[str, Any]:
    raw = model.model_json_schema()
    schema = _resolve_refs(raw, raw)
    schema.pop("title", None)
    schema.setdefault("type", "object")
    properties = schema.setdefault("properties", {})
    # The tool name is the trusted source of the action.  Constrain the
    # argument as well so providers that validate schemas cannot drift.
    properties["action"] = {"type": "string", "enum": [action_name]}
    required = set(schema.get("required") or [])
    required.add("action")
    schema["required"] = sorted(required)
    return schema


def _manual_schema(
    action_name: str,
    properties: dict[str, Any],
    required: list[str],
) -> dict[str, Any]:
    return {
        "type": "object",
        "required": ["action", *required],
        "properties": {
            "action": {"type": "string", "enum": [action_name]},
            **properties,
        },
        "additionalProperties": False,
    }


def _action(
    name: str,
    description: str,
    *,
    model: type[BaseModel] | None = None,
    schema: dict[str, Any] | None = None,
    critical: bool = False,
) -> ActionSpec:
    return ActionSpec(
        name=name,
        description=description,
        model=model,
        schema=schema,
        critical=critical,
    )


_ACTION_SPECS: dict[str, tuple[ActionSpec, ...]] = {
    "research-board": (
        _action(
            "add_claim",
            "Добавить новое утверждение (claim) на исследовательскую доску",
            model=ClaimAction,
        ),
        _action(
            "update_claim",
            "Обновить текст существующего утверждения",
            model=ClaimAction,
        ),
        _action(
            "add_source",
            "Добавить источник (статью, отчёт, документ)",
            model=SourceAction,
        ),
        _action(
            "add_evidence",
            "Добавить цитату или фрагмент доказательства с привязкой к источнику",
            model=EvidenceAction,
        ),
        _action(
            "add_link",
            "Связать доказательство с утверждением как поддерживающее или противоречащее",
            model=AddLink,
        ),
        _action(
            "remove_link",
            "Удалить одну связь между утверждением и доказательством",
            model=RemoveLink,
        ),
        _action(
            "set_resolution",
            "Зафиксировать разрешение противоречия по противоречащей связи",
            model=SetResolution,
        ),
        _action(
            "delete_claim",
            "Удалить утверждение и все связанные с ним связи",
            model=DeleteClaim,
            critical=True,
        ),
        _action(
            "bulk_delete_links",
            "Массово удалить несколько связей с доски",
            model=BulkDeleteLinks,
            critical=True,
        ),
        _action(
            "export",
            "Экспортировать текущее состояние исследовательской доски",
            model=BoardExport,
            critical=True,
        ),
    ),
    "project-planner": (
        _action(
            "add_task",
            "Добавить задачу в план проекта",
            model=TaskAction,
        ),
        _action(
            "update_task",
            "Обновить существующую задачу плана",
            model=TaskAction,
        ),
        _action(
            "add_dependency",
            "Добавить зависимость между задачами",
            model=AddDependency,
        ),
        _action(
            "remove_dependency",
            "Удалить зависимость между задачами",
            model=RemoveDependency,
        ),
        _action(
            "set_deadline",
            "Задать целевой дедлайн плана",
            model=SetDeadline,
        ),
        _action(
            "delete_task",
            "Удалить задачу из плана",
            model=DeleteTask,
            critical=True,
        ),
        _action(
            "bulk_shift_durations",
            "Массово изменить длительности нескольких задач",
            model=BulkShiftDurations,
            critical=True,
        ),
        _action(
            "export",
            "Экспортировать текущий план проекта",
            model=ExportPlan,
            critical=True,
        ),
    ),
    "data-explorer": (
        _action(
            "set_filter",
            "Добавить фильтр к текущей конфигурации Data Explorer",
            schema=_manual_schema(
                "set_filter",
                {
                    "column": {"type": "string", "minLength": 1},
                    "operator": {
                        "type": "string",
                        "enum": ["eq", "contains", "gte", "lte"],
                    },
                    "value": {
                        "type": ["string", "number", "boolean", "null"]
                    },
                },
                ["column", "operator", "value"],
            ),
        ),
        _action(
            "set_group_by",
            "Сгруппировать данные по колонке",
            schema=_manual_schema(
                "set_group_by",
                {"group_column": {"type": "string", "minLength": 1}},
                ["group_column"],
            ),
        ),
        _action(
            "set_what_if",
            "Применить what-if множитель к числовой колонке",
            schema=_manual_schema(
                "set_what_if",
                {
                    "parameter": {"type": "string", "minLength": 1},
                    "multiplier": {"type": "number"},
                },
                ["parameter", "multiplier"],
            ),
        ),
        _action(
            "reset_configuration",
            "Сбросить фильтры, группировку и what-if",
            schema=_manual_schema("reset_configuration", {}, []),
            critical=True,
        ),
        _action(
            "export",
            "Экспортировать текущее состояние Data Explorer",
            schema=_manual_schema("export", {}, []),
            critical=True,
        ),
    ),
}


def _parameters(spec: ActionSpec) -> dict[str, Any]:
    if spec.model is not None:
        return _model_schema(spec.model, spec.name)
    if spec.schema is not None:
        return copy.deepcopy(spec.schema)
    return _manual_schema(spec.name, {}, [])


def build_agent_manifest(manifest: AppManifest) -> dict[str, Any]:
    """Return a rich manifest that the agent hub can turn into tools."""

    specs = _ACTION_SPECS.get(manifest.app_id, ())
    critical = set(manifest.critical_actions)
    actions = []
    for spec in specs:
        actions.append(
            {
                "action": spec.name,
                "description": spec.description,
                "requires_confirmation": spec.critical or spec.name in critical,
                "input_schema": _parameters(spec),
            }
        )

    return {
        "app_id": manifest.app_id,
        "title": manifest.title,
        "description": manifest.description,
        "version": manifest.version,
        "state_schema_version": manifest.state_schema_version,
        "endpoints": {"base_path": BASE_PATHS.get(manifest.app_id)},
        "allowed_actions": actions,
    }


def explorer_configuration_schema() -> dict[str, Any]:
    """Expose the Data Explorer configuration schema for diagnostics/tests."""

    return Configuration.model_json_schema()


__all__ = [
    "ActionSpec",
    "BASE_PATHS",
    "build_agent_manifest",
    "explorer_configuration_schema",
]
