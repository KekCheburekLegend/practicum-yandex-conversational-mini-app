"""История диалогов для оболочки чата.

Эндпоинт общий для всего runtime, потому что должен отдавать сообщения
handoff от любого mini-app, а не только от одного модуля.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy import desc, select, func
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import CurrentUserDep, verify_conversation_access
from models.tables import AppSession, AuditEvent, Conversation, Message, RouteTrace, Dataset
from services.agent_summary import collaboration_summary, reconcile_agent_payload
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
    rows = message_res.all()

    # Структурированный результат агента хранит ожидающие подтверждения, а
    # решения по ним лежат в общем журнале аудита. Сверяем их при чтении,
    # чтобы после перезагрузки карточка показывала актуальный статус.
    pending_ids: set[int] = set()
    for message, _trace in rows:
        payload = message.agent_payload
        if not isinstance(payload, dict):
            continue
        for item in payload.get("pending_confirmations") or []:
            cid = item.get("confirmation_id") if isinstance(item, dict) else None
            if cid is not None and str(cid).isdigit():
                pending_ids.add(int(cid))

    audit_states: dict[tuple[str, int], dict] = {}
    session_versions: dict[str, int] = {}
    if pending_ids:
        audit_res = await db.execute(
            select(AuditEvent).where(AuditEvent.id.in_(pending_ids))
        )
        for audit in audit_res.scalars().all():
            audit_states[(audit.app_session_id, audit.id)] = {
                "decision": audit.decision,
                "state_version": audit.state_version,
            }
        session_ids = {
            message.app_session_id for message, _ in rows if message.app_session_id
        }
        if session_ids:
            session_res = await db.execute(
                select(AppSession.id, AppSession.current_version).where(
                    AppSession.id.in_(session_ids)
                )
            )
            session_versions = {sid: version for sid, version in session_res.all()}

    messages = []
    last_user_content: str | None = None
    for message, trace in rows:
        if message.role == "user":
            last_user_content = message.content

        agent_payload = None
        if isinstance(message.agent_payload, dict):
            audits: dict[str, dict] = {}
            if message.app_session_id:
                for item in message.agent_payload.get("pending_confirmations") or []:
                    cid = item.get("confirmation_id") if isinstance(item, dict) else None
                    if cid is not None and str(cid).isdigit():
                        audit = audit_states.get((message.app_session_id, int(cid)))
                        if audit is not None:
                            audits[str(cid)] = audit
            agent_payload = reconcile_agent_payload(
                message.agent_payload,
                session_version=(
                    session_versions.get(message.app_session_id)
                    if message.app_session_id
                    else None
                ),
                audits=audits,
            )

        content = message.content
        if agent_payload is not None and agent_payload != message.agent_payload:
            content = collaboration_summary(agent_payload)

        messages.append(
            {
                "message_id": message.id,
                "role": message.role,
                "content": content,
                "dataset_id": message.dataset_id,
                "app_session_id": message.app_session_id,
                "state_version": message.state_version,
                "handoff_payload": message.handoff_payload,
                "agent_payload": agent_payload,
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
