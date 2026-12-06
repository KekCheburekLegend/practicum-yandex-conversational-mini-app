"""State handoff: turn a versioned mini-app state into a chat message.

The runtime owns the final step of the chat -> mini-app -> chat loop.  An app
module builds a structured result from its own state, the runtime persists the
result as a ``studio`` message and links it to the exact state version.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.security import verify_conversation_access
from models.tables import AppSession, Dataset, Message, StateVersion

SUPPORTED_APPS = frozenset({"data-explorer", "project-planner", "research-board"})


class HandoffError(Exception):
    """Base class for expected handoff failures."""


class UnsupportedApp(HandoffError):
    """The requested app does not participate in the shared runtime."""


class SessionNotFound(HandoffError):
    """The app session or the requested state version does not exist."""


def _state_envelope(session: AppSession, state: StateVersion) -> dict[str, Any]:
    return {
        "session_id": session.id,
        "app_id": session.app_id,
        "app_version": session.app_version,
        "state_schema_version": session.state_schema_version,
        "state_version": state.state_version,
        "updated_at": state.created_at.isoformat() if state.created_at else datetime.now(UTC).isoformat(),
    }


def _data_explorer_result(
        session: AppSession,
        state: StateVersion,
        dataset: Dataset | None,
) -> dict[str, Any]:
    payload = state.payload or {}
    result: dict[str, Any] = {
        "configuration": payload.get("configuration", {}),
        "aggregates": payload.get("aggregates", {}),
    }
    if dataset is not None:
        result["dataset"] = {
            "dataset_id": dataset.id,
            "filename": dataset.filename,
            "sha256": dataset.sha256,
            "algorithm_version": session.algorithm_version,
        }
    return result


def _project_planner_result(
        session: AppSession,
        state: StateVersion,
        conversation_id: str,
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
    return handoff(envelope, conversation_id)


def _research_board_result(
        session: AppSession,
        state: StateVersion,
        conversation_id: str,
) -> dict[str, Any]:
    # Imported lazily so the runtime can be merged before the Research Board
    # backend lands in the main branch.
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
    return handoff(envelope, conversation_id)


def build_handoff(
        session: AppSession,
        state: StateVersion,
        conversation_id: str,
        dataset: Dataset | None = None,
) -> dict[str, Any]:
    """Build the structured result for one app state without persisting it."""

    if session.app_id not in SUPPORTED_APPS:
        raise UnsupportedApp(f"Unknown app_id: {session.app_id}")

    if session.app_id == "data-explorer":
        result = _data_explorer_result(session, state, dataset)
    elif session.app_id == "project-planner":
        result = _project_planner_result(session, state, conversation_id)["result"]
    else:
        result = _research_board_result(session, state, conversation_id)["result"]

    return {
        **_state_envelope(session, state),
        "conversation_id": conversation_id,
        "result": result,
    }


def _summary(app_id: str, state_version: int) -> str:
    title = {
        "data-explorer": "Data Explorer",
        "project-planner": "Project Planner",
        "research-board": "Research Board",
    }[app_id]
    return f"{title}: итог сохранён в чат (версия состояния {state_version})."


async def handoff_session(
        db: AsyncSession,
        user: Any,
        app_id: str,
        session_id: str,
        version: int | None = None,
) -> dict[str, Any]:
    """Persist a structured handoff and return it with the message id.

    The operation is idempotent for the same ``(app_session_id, state_version)``:
    repeating a handoff returns the previously created chat message instead of
    duplicating it.
    """

    session_res = await db.execute(
        select(AppSession).where(AppSession.id == session_id, AppSession.app_id == app_id)
    )
    session = session_res.scalar_one_or_none()
    if session is None:
        raise SessionNotFound("App session not found")

    await verify_conversation_access(session.conversation_id, user, db)

    target_version = session.current_version if version is None else version
    state_res = await db.execute(
        select(StateVersion).where(
            StateVersion.app_session_id == session.id,
            StateVersion.state_version == target_version,
        )
    )
    state = state_res.scalar_one_or_none()
    if state is None:
        raise SessionNotFound("State version not found")

    existing_res = await db.execute(
        select(Message)
        .where(
            Message.app_session_id == session.id,
            Message.state_version == state.state_version,
            Message.role == "studio",
        )
        .order_by(Message.id.asc())
        .limit(1)
    )
    existing = existing_res.scalars().first()
    if existing is not None and existing.handoff_payload is not None:
        return {**existing.handoff_payload, "message_id": existing.id}

    dataset = None
    if app_id == "data-explorer" and session.dataset_id:
        dataset_res = await db.execute(
            select(Dataset).where(
                Dataset.id == session.dataset_id,
                Dataset.conversation_id == session.conversation_id,
            )
        )
        dataset = dataset_res.scalar_one_or_none()

    payload = build_handoff(session, state, session.conversation_id, dataset)
    message = Message(
        conversation_id=session.conversation_id,
        role="studio",
        content=_summary(app_id, state.state_version),
        app_session_id=session.id,
        state_version=state.state_version,
        handoff_payload=payload,
    )
    db.add(message)
    await db.commit()
    await db.refresh(message)
    return {**payload, "message_id": message.id}
