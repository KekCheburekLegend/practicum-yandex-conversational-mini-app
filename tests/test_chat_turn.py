"""Turn persistence for /api/v1/chat/route, checked against in-memory SQLite.

These tests do not need PostgreSQL: they swap the application session factory
for a disposable SQLite database and call the handler directly.  They cover the
two regressions that were visible in the chat shell: duplicated user messages
on a manual selection and a lost route/candidate payload after reload.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from backend import main
from core.database import Base
from models.tables import Conversation, Message, RouteTrace, User
from router.neural import RouteOutcome
from runtime.conversations import get_history
from services.ai_client import AIService


class ManualRouter:
    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-router",
            status="manual_selection",
            app_id=None,
            candidates=["research-board", "data-explorer"],
            confidence=0.42,
            scores={"research-board": 0.42, "data-explorer": 0.38, "unknown": 0.20},
            reason="low_margin",
        )


class ChatRouter:
    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-router",
            status="chat",
            app_id=None,
            candidates=[],
            confidence=0.3,
            scores={"unknown": 0.7, "research-board": 0.3},
            reason="no_intent_evidence",
        )


def test_manual_selection_reuses_the_original_turn():
    async def scenario() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        session_factory = async_sessionmaker(engine, expire_on_commit=False)
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original = main.AsyncSessionLocal
        main.AsyncSessionLocal = session_factory

        try:
            async with session_factory() as db:
                user = User(
                    id="user-1",
                    username="tester",
                    display_name="Tester",
                    role="student",
                    created_at=datetime.now(UTC),
                )
                db.add(user)
                await db.commit()

            first = await main.route_chat_message(
                main.ChatRouteRequest(query="Сравни данные и источники."),
                ManualRouter(),
                user,
                AIService(),
            )
            assert first["status"] == "manual_selection"
            assert first["candidates"] == ["research-board", "data-explorer"]
            conversation_id = first["conversation_id"]

            async with session_factory() as db:
                history = await get_history(conversation_id, user, db)
            turns = history["messages"]
            assert [item["role"] for item in turns] == ["user", "studio"]
            assert turns[1]["inspect"]["status"] == "manual_selection"
            assert turns[1]["inspect"]["candidates"] == ["research-board", "data-explorer"]
            assert turns[1]["source_query"] == "Сравни данные и источники."

            second = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Сравни данные и источники.",
                    conversation_id=conversation_id,
                    manual_app_id="research-board",
                ),
                ManualRouter(),
                user,
                AIService(),
            )
            assert second["status"] == "matched"
            assert second["app_id"] == "research-board"
            assert second["message_id"] == first["message_id"]

            async with session_factory() as db:
                messages = (
                    await db.execute(
                        select(Message)
                        .where(Message.conversation_id == conversation_id)
                        .order_by(Message.id)
                    )
                ).scalars().all()
                traces = (await db.execute(select(RouteTrace))).scalars().all()

            assert [item.role for item in messages] == ["user", "studio"]
            assert len(traces) == 1
            assert traces[0].status == "matched"
            assert traces[0].selected_app == "research-board"
            assert traces[0].candidates == ["research-board"]
            assert traces[0].message_id == messages[1].id

            async with session_factory() as db:
                history = await get_history(conversation_id, user, db)
            turns = history["messages"]
            assert len(turns) == 2
            assert turns[1]["inspect"]["status"] == "matched"
            assert turns[1]["inspect"]["selected_app"] == "research-board"
        finally:
            main.AsyncSessionLocal = original
            await engine.dispose()

    asyncio.run(scenario())


def test_chat_status_answers_without_launching_an_app():
    async def scenario() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        session_factory = async_sessionmaker(engine, expire_on_commit=False)
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original = main.AsyncSessionLocal
        main.AsyncSessionLocal = session_factory

        try:
            async with session_factory() as db:
                user = User(
                    id="user-2",
                    username="tester2",
                    display_name="Tester Two",
                    role="student",
                    created_at=datetime.now(UTC),
                )
                db.add(user)
                await db.commit()

            response = await main.route_chat_message(
                main.ChatRouteRequest(query="Привет! Расскажи анекдот."),
                ChatRouter(),
                user,
                AIService(),
            )
            assert response["status"] == "chat"
            assert response["app_id"] is None
            assert response["candidates"] == []
            assert response["launch_endpoint"] is None
            assert response["answer"]

            async with session_factory() as db:
                conversation = await db.get(Conversation, response["conversation_id"])
                studio = await db.get(Message, response["assistant_message_id"])
                trace = await db.get(RouteTrace, response["route_trace_id"])
            assert conversation is not None
            assert studio is not None and studio.role == "studio"
            assert studio.content == response["answer"]
            assert trace is not None and trace.status == "chat"
        finally:
            main.AsyncSessionLocal = original
            await engine.dispose()

    asyncio.run(scenario())
