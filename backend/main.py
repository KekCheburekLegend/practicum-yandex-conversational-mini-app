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

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import select, desc
from sqlalchemy.ext.asyncio import AsyncSession
from models.tables import AppSession

from api.auth import router as auth_router
from core.base_storage import StoreConflict, StoreNotFound
from core.database import AsyncSessionLocal, app_engine, get_db, heavy_engine
from core.security import CurrentUserDep, verify_conversation_access
from explorer.app import router as explorer_router
from models.tables import Conversation, Dataset, Message, RouteTrace
from project_planner.app import router as planner_router
from project_planner.planner import InvalidAction as PlannerInvalidAction
from research_board.app import router as board_router
from research_board.board import InvalidAction as BoardInvalidAction

from router.neural import OnnxE5Router, RouterDep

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
            d_res = await db.execute(select(Dataset).where(Dataset.id == payload.dataset_id))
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

        launch_endpoints = {
            "data-explorer": "/api/data-explorer/sessions",
            "research-board": "/api/research-board/sessions",
            "project-planner": "/api/project-planner/sessions",
        }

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
    msg = msg_res.scalar_one()
    await verify_conversation_access(msg.conversation_id, current_user, db)
    return trace


@app.get("/api/v1/conversations")
async def list_user_conversations(
        current_user: CurrentUserDep,
        db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(Conversation)
        .where(Conversation.user_id == current_user.id)
        .order_by(desc(Conversation.created_at))
    )
    conversations = res.scalars().all()
    return {
        "conversations": [
            {
                "id": c.id,
                "title": c.title,
                "created_at": c.created_at,
            }
            for c in conversations
        ]
    }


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

    # 2. Все запущенные мини-приложения в этом диалоге
    sess_res = await db.execute(
        select(AppSession)
        .where(AppSession.conversation_id == conv.id)
        .order_by(AppSession.created_at.asc())
    )
    sessions_history = [
        {
            "session_id": s.id,
            "app_id": s.app_id,
            "title": s.title,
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


app.include_router(auth_router)
app.include_router(planner_router)
app.include_router(explorer_router)
app.include_router(board_router)


@app.exception_handler(StoreNotFound)
async def not_found_handler(_, exc: StoreNotFound):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(StoreConflict)
async def conflict_handler(_, exc: StoreConflict):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.exception_handler(PlannerInvalidAction)
async def invalid_action_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.exception_handler(BoardInvalidAction)
async def invalid_action_handler(_, exc: Exception):
    return JSONResponse({"detail": str(exc)}, status_code=422)
