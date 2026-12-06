import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

# Гарантируем, что папка backend/ в путях поиска модулей Python при запуске откуда угодно
BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import router as auth_router
from core.base_storage import StoreConflict, StoreNotFound
from core.database import AsyncSessionLocal, app_engine, get_db, heavy_engine
from core.security import CurrentUserDep, verify_conversation_access
from explorer.app import router as explorer_router
from models.tables import AppSession, Conversation, Dataset, Message, RouteTrace
from project_planner.app import router as planner_router
from project_planner.planner import InvalidAction as PlannerInvalidAction
from project_planner.storage import Conflict as PlannerConflict, NotFound as PlannerNotFound
from research_board.app import router as board_router
from research_board.board import InvalidAction as BoardInvalidAction
from research_board.storage import Conflict as BoardConflict, NotFound as BoardNotFound
from router.neural import OnnxE5Router, RouterDep
from services.storage_s3 import S3Dep

ONNX_DIR = Path(os.getenv("ONNX_ARTIFACT_DIR", str(BASE_DIR / "artifacts" / "e5_small_onnx_int8")))


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 1. Инициализация, автозагрузка с Hugging Face (если нужно) и прогрев ONNX INT8 модели
    neural_router = OnnxE5Router(
        artifact_dir=ONNX_DIR,
        hf_repo_id=os.getenv("HF_ROUTER_REPO", "KekCheburekLegend/practicum-yandex-conversational-mini-app"),
        threshold=float(os.getenv("ROUTER_THRESHOLD", "0.65")),
        margin=float(os.getenv("ROUTER_MARGIN", "0.15")),
    )
    neural_router.route("warmup")
    app.state.router = neural_router

    yield

    # 2. Корректное закрытие обоих пулов БД при остановке сервера
    await app_engine.dispose()
    await heavy_engine.dispose()


app = FastAPI(
    title="Conversational Mini-App Studio",
    description="Самостоятельная платформа без интеграции с ChatGPT/OpenAI.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # исправить CORS под прод
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatRouteRequest(BaseModel):
    conversation_id: str | None = None
    query: str
    dataset_id: str | None = None
    manual_app_id: str | None = None


@app.get("/health")
async def healthcheck():
    return {"status": "ok", "router": "e5-small-attn-int8-hf"}


@app.post("/api/v1/chat/route")
async def route_chat_message(
        payload: ChatRouteRequest,
        router: RouterDep,
        current_user: CurrentUserDep,
):
    launch_endpoints = {
        "data-explorer": "/api/data-explorer/sessions",
        "research-board": "/api/research-board/sessions",
        "project-planner": "/api/project-planner/sessions",
    }

    if payload.manual_app_id and payload.manual_app_id not in launch_endpoints:
        raise HTTPException(status_code=422, detail=f"Неизвестный manual_app_id: '{payload.manual_app_id}'")

    t0 = time.perf_counter()
    outcome = await asyncio.to_thread(
        router.route,
        payload.query,
        bool(payload.dataset_id),
    )
    latency_ms = round((time.perf_counter() - t0) * 1000, 2)

    if payload.manual_app_id:
        outcome.status = "matched"
        outcome.app_id = payload.manual_app_id
        outcome.reason = "manual_user_selection"

    # 2. Короткая транзакция в приоритетном пуле БД для записи сообщения и трассировки Inspect
    async with AsyncSessionLocal() as db:
        if payload.conversation_id:
            conv = await verify_conversation_access(payload.conversation_id, current_user, db)
        else:
            conv = Conversation(user_id=current_user.id, title=payload.query[:60])
            db.add(conv)
            await db.flush()

        valid_dataset_id = None
        if payload.dataset_id:
            d_res = await db.execute(
                select(Dataset).where(
                    Dataset.id == payload.dataset_id,
                    Dataset.conversation_id == conv.id,
                )
            )
            if d_res.scalar_one_or_none():
                valid_dataset_id = payload.dataset_id

        msg = Message(
            conversation_id=conv.id,
            role="user",
            content=payload.query,
            dataset_id=valid_dataset_id,
        )
        db.add(msg)
        await db.flush()

        trace = RouteTrace(
            message_id=msg.id,
            model_version=outcome.model_version,
            status=outcome.status,
            selected_app=outcome.app_id,
            candidates=outcome.candidates,
            confidence=outcome.confidence,
            scores=outcome.scores,
            reason=outcome.reason,
            latency_ms=latency_ms,
        )
        db.add(trace)
        await db.commit()
        await db.refresh(trace)

        return {
            "conversation_id": conv.id,
            "message_id": msg.id,
            "route_trace_id": trace.id,
            "status": outcome.status,
            "app_id": outcome.app_id,
            "candidates": outcome.candidates,
            "launch_endpoint": launch_endpoints.get(outcome.app_id) if outcome.app_id else None,
            "inspect": {
                "model": outcome.model_version,
                "confidence": outcome.confidence,
                "scores": outcome.scores,
                "reason": outcome.reason,
                "latency_ms": latency_ms,
            },
        }


@app.get("/api/v1/inspect/{route_trace_id}")
async def get_inspect_trace(
        route_trace_id: int,
        current_user: CurrentUserDep,
        db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(RouteTrace).where(RouteTrace.id == route_trace_id))
    trace = res.scalar_one_or_none()
    if not trace:
        raise HTTPException(status_code=404, detail="Запись Inspect не найдена")

    msg_res = await db.execute(select(Message).where(Message.id == trace.message_id))
    # ИСПРАВЛЕНО: scalar_one() бросал NoResultFound (500) при битой ссылке.
    msg = msg_res.scalar_one_or_none()
    if msg is None:
        raise HTTPException(status_code=404, detail="Сообщение для записи Inspect не найдено")
    await verify_conversation_access(msg.conversation_id, current_user, db)
    return trace


@app.get("/api/v1/conversations")
async def list_user_conversations(
        current_user: CurrentUserDep,
        db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(Conversation, AppSession)
        .outerjoin(AppSession, AppSession.conversation_id == Conversation.id)
        .where(Conversation.user_id == current_user.id)
        .order_by(desc(Conversation.created_at), AppSession.created_at.asc())
    )

    grouped: dict[str, dict] = {}
    for conv, sess in res.all():
        if conv.id not in grouped:
            grouped[conv.id] = {
                "id": conv.id,
                "title": getattr(conv, "title", None) or f"Диалог {conv.id[:8]}",
                "created_at": conv.created_at,
                "active_session_id": None,
                "sessions": [],
            }
        if sess is not None:
            grouped[conv.id]["active_session_id"] = sess.id
            grouped[conv.id]["sessions"].append(
                {
                    "session_id": sess.id,
                    "app_id": sess.app_id,
                    "current_version": sess.current_version,
                }
            )

    return {"conversations": list(grouped.values())}


@app.get("/api/v1/conversations/{conversation_id}/history")
async def get_conversation_history(
        conversation_id: str,
        current_user: CurrentUserDep,
        db: AsyncSession = Depends(get_db),
):
    conv = await verify_conversation_access(conversation_id, current_user, db)

    msg_res = await db.execute(
        select(Message, RouteTrace)
        .outerjoin(RouteTrace, RouteTrace.message_id == Message.id)
        .where(Message.conversation_id == conv.id)
        .order_by(Message.id.asc())
    )
    messages_history = [
        {
            "message_id": msg.id,
            "role": msg.role,
            "content": msg.content,
            "dataset_id": msg.dataset_id,
            "created_at": msg.created_at,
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
        for msg, trace in msg_res.all()
    ]

    sess_res = await db.execute(
        select(AppSession)
        .where(AppSession.conversation_id == conv.id)
        .order_by(AppSession.created_at.asc())
    )
    sessions_history = [
        {
            "session_id": s.id,
            "app_id": s.app_id,
            "current_version": s.current_version,
            "created_at": s.created_at,
        }
        for s in sess_res.scalars().all()
    ]

    return {
        "conversation": {"id": conv.id, "title": conv.title},
        "messages": messages_history,
        "sessions": sessions_history,
    }


@app.delete("/api/v1/conversations/{conversation_id}", status_code=204)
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


app.include_router(auth_router)
app.include_router(planner_router)
app.include_router(explorer_router)
app.include_router(board_router)


@app.exception_handler(PlannerNotFound)
@app.exception_handler(BoardNotFound)
@app.exception_handler(StoreNotFound)
async def not_found_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(PlannerConflict)
@app.exception_handler(BoardConflict)
@app.exception_handler(StoreConflict)
async def conflict_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.exception_handler(PlannerInvalidAction)
@app.exception_handler(BoardInvalidAction)
async def invalid_action_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.delete("/api/v1/conversations/{conversation_id}", status_code=204)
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

    for key in candidate_keys:
        ref_count = await db.scalar(
            select(func.count()).select_from(Dataset).where(Dataset.s3_key == key)
        )
        if ref_count == 0:
            await s3.delete_file(key)


app.include_router(auth_router)
app.include_router(planner_router)
app.include_router(explorer_router)
app.include_router(board_router)


@app.exception_handler(PlannerNotFound)
@app.exception_handler(BoardNotFound)
@app.exception_handler(StoreNotFound)
async def not_found_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(PlannerConflict)
@app.exception_handler(BoardConflict)
@app.exception_handler(StoreConflict)
async def conflict_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.exception_handler(PlannerInvalidAction)
@app.exception_handler(BoardInvalidAction)
async def invalid_action_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=422)
