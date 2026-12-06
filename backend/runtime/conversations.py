"""Conversation history for the Chat Shell.

The history endpoint is part of the shared runtime because it must expose the
handoff messages produced by every mini-app, not only by one app module.
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import CurrentUserDep, verify_conversation_access
from models.tables import AppSession, Conversation, Message, RouteTrace

router = APIRouter(prefix="/api/v1/conversations", tags=["Runtime"])


@router.get("")
async def list_conversations(
        current_user: CurrentUserDep,
        db: Annotated[AsyncSession, Depends(get_db)],
):
    conv_res = await db.execute(
        select(Conversation)
        .where(Conversation.user_id == current_user.id)
        .order_by(desc(Conversation.created_at))
    )
    conversations = conv_res.scalars().all()

    session_res = await db.execute(
        select(AppSession)
        .where(AppSession.conversation_id.in_([item.id for item in conversations]))
        .order_by(AppSession.created_at.asc())
    )
    sessions_by_conversation: dict[str, list[dict]] = {}
    active_by_conversation: dict[str, str] = {}
    for session in session_res.scalars().all():
        sessions_by_conversation.setdefault(session.conversation_id, []).append({
            "session_id": session.id,
            "app_id": session.app_id,
            "current_version": session.current_version,
            "status": session.status,
        })
        active_by_conversation[session.conversation_id] = session.id

    return {
        "conversations": [
            {
                "id": item.id,
                "title": item.title,
                "created_at": item.created_at,
                "active_session_id": active_by_conversation.get(item.id),
                "sessions": sessions_by_conversation.get(item.id, []),
            }
            for item in conversations
        ]
    }


@router.get("/{conversation_id}/history")
async def get_history(
        conversation_id: str,
        current_user: CurrentUserDep,
        db: Annotated[AsyncSession, Depends(get_db)],
):
    conversation = await verify_conversation_access(conversation_id, current_user, db)

    message_res = await db.execute(
        select(Message, RouteTrace)
        .outerjoin(RouteTrace, RouteTrace.message_id == Message.id)
        .where(Message.conversation_id == conversation.id)
        .order_by(Message.id.asc())
    )
    messages = [
        {
            "message_id": message.id,
            "role": message.role,
            "content": message.content,
            "dataset_id": message.dataset_id,
            "app_session_id": message.app_session_id,
            "state_version": message.state_version,
            "handoff_payload": message.handoff_payload,
            "created_at": message.created_at,
            "inspect": {
                "route_trace_id": trace.id,
                "status": trace.status,
                "selected_app": trace.selected_app,
                "confidence": trace.confidence,
                "reason": trace.reason,
                "latency_ms": trace.latency_ms,
            }
            if trace
            else None,
        }
        for message, trace in message_res.all()
    ]

    session_res = await db.execute(
        select(AppSession)
        .where(AppSession.conversation_id == conversation.id)
        .order_by(AppSession.created_at.asc())
    )
    sessions = [
        {
            "session_id": item.id,
            "app_id": item.app_id,
            "current_version": item.current_version,
            "status": item.status,
            "created_at": item.created_at,
        }
        for item in session_res.scalars().all()
    ]

    return {
        "conversation": {"id": conversation.id, "title": conversation.title},
        "messages": messages,
        "sessions": sessions,
    }
