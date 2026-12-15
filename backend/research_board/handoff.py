"""Structured handoff result for a Research Board state version."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any


def build_result(
    session: Any,
    state: Any,
    conversation_id: str,
    dataset: Any = None,
) -> dict[str, Any]:
    from research_board.board import handoff
    from research_board.models import Board, StateEnvelope

    envelope = StateEnvelope(
        session_id=session.id,
        app_version=session.app_version,
        state_schema_version=session.state_schema_version,
        state_version=state.state_version,
        payload=Board.model_validate(state.payload),
        updated_at=state.created_at or datetime.now(UTC),
    )
    return handoff(envelope, conversation_id)["result"]


__all__ = ["build_result"]
