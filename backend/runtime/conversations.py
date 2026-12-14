"""Conversation history for the Chat Shell.

The history endpoint is part of the shared runtime because it must expose the
handoff messages produced by every mini-app, not only by one app module.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy import desc, select, func
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import CurrentUserDep, verify_conversation_access
from models.tables import AppSession, Conversation, Message, RouteTrace, Dataset
from services.storage_s3 import S3Dep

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
    messages = []
    last_user_content: str | None = None
    for message, trace in message_res.all():
        if message.role == "user":
            last_user_content = message.content
        messages.append(
            {
                "message_id": message.id,
                "role": message.role,
                "content": message.content,
                "dataset_id": message.dataset_id,
                "app_session_id": message.app_session_id,
                "state_version": message.state_version,
                "handoff_payload": message.handoff_payload,
                "created_at": message.created_at,
                "source_query": message.content if message.role == "user" else last_user_content,
                "inspect": {
                    "route_trace_id": trace.id,
                    "model_version": trace.model_version,
                    "status": trace.status,
                    "selected_app": trace.selected_app,
                    "candidates": trace.candidates or [],
                    "confidence": trace.confidence,
                    "scores": trace.scores or {},
                    "reason": trace.reason,
                    "latency_ms": trace.latency_ms,
                }
                if trace
                else None,
            }
        )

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

@router.delete("/{conversation_id}", status_code=204)
async def delete_conversation(
        conversation_id: str,
        current_user: CurrentUserDep,
        s3: S3Dep,
        db: AsyncSession = Depends(get_db),
):
    conv = await verify_conversation_access(conversation_id, current_user, db)

    # 1. Собираем s3_key файлов этого диалога до каскадного удаления
    keys_res = await db.execute(
        select(Dataset.s3_key).where(
            Dataset.conversation_id == conv.id,
            Dataset.s3_key.is_not(None),
        )
    )
    candidate_keys = {row[0] for row in keys_res.all()}

    await db.delete(conv)
    await db.commit()

    # 2. Удаляем из S3 только те файлы, на которые больше нет ссылок в других диалогах
    for key in candidate_keys:
        ref_count = await db.scalar(
            select(func.count()).select_from(Dataset).where(Dataset.s3_key == key)
        )
        if ref_count == 0:
            await s3.delete_file(key)

    # ИСПРАВЛЕНО: явный Response(204) вместо неявного None.
    return Response(status_code=204)
