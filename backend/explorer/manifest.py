"""Data Explorer manifest, owned by the app package."""

from __future__ import annotations

from registry.models import AppManifest
from registry.version import APP_VERSION, STATE_SCHEMA_VERSION

APP_ID = "data-explorer"


def manifest() -> AppManifest:
    return AppManifest(
        app_id=APP_ID,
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


__all__ = ["APP_ID", "manifest"]
