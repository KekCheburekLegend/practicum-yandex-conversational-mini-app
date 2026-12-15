"""Structured handoff result for a Project Planner state version."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any


def build_result(
    session: Any,
    state: Any,
    conversation_id: str,
    dataset: Any = None,
) -> dict[str, Any]:
    from project_planner.model import Plan, StateEnvelope
    from project_planner.planner import handoff

    envelope = StateEnvelope(
        session_id=session.id,
        app_version=session.app_version,
        state_schema_version=session.state_schema_version,
        state_version=state.state_version,
        payload=Plan.model_validate(state.payload),
        updated_at=state.created_at or datetime.now(UTC),
    )
    return handoff(envelope, conversation_id)["result"]


__all__ = ["build_result"]
