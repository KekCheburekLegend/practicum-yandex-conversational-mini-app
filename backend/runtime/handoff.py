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
from registry.plugins import find_plugin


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


def build_handoff(
        session: AppSession,
        state: StateVersion,
        conversation_id: str,
        dataset: Dataset | None = None,
) -> dict[str, Any]:
    """Build the structured result for one app state without persisting it.

    The app package owns the builder: the runtime has no per-app branches, so a
    new plugin participates without editing this module.
    """

    plugin = find_plugin(session.app_id)
    if plugin is None or plugin.handoff is None:
        raise UnsupportedApp(f"Unknown app_id: {session.app_id}")

    result = plugin.handoff(session, state, conversation_id, dataset)

    return {
        **_state_envelope(session, state),
        "conversation_id": conversation_id,
        "result": result,
    }


def _summary(app_id: str, state_version: int) -> str:
    plugin = find_plugin(app_id)
    title = plugin.title if plugin is not None else app_id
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
