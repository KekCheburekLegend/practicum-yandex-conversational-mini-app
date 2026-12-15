"""Project Planner manifest, owned by the app package."""

from __future__ import annotations

from registry.models import AppManifest
from registry.version import APP_VERSION, STATE_SCHEMA_VERSION

APP_ID = "project-planner"


def manifest() -> AppManifest:
    return AppManifest(
        app_id=APP_ID,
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


__all__ = ["APP_ID", "manifest"]
