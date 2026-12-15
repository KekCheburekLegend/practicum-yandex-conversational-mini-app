"""Research Board manifest, owned by the app package."""

from __future__ import annotations

from registry.models import AppManifest
from registry.version import APP_VERSION, STATE_SCHEMA_VERSION

APP_ID = "research-board"


def manifest() -> AppManifest:
    return AppManifest(
        app_id=APP_ID,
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


__all__ = ["APP_ID", "manifest"]
