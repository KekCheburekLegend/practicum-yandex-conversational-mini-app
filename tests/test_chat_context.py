"""Chat turn with an open mini-app session and attachments.

This is the automated version of the "long AI call with context" checklist item:
the route handler resolves the app state from the database, wraps it and the
attachments as data, waits for a slow provider, persists the answer and leaves
the session usable for the next turn.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from backend import main
from core.database import Base
from core.rate_limit import ai_limiter
from models.tables import AppSession, Conversation, Message, StateVersion, User
from router.neural import RouteOutcome
from runtime.conversations import get_history
from services.ai_client import AIConfig, AIService


class MatchedRouter:
    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-router",
            status="matched",
            app_id="data-explorer",
            candidates=["data-explorer"],
            confidence=1.0,
            scores={"data-explorer": 1.0},
            reason="test match",
        )


class SlowCompletions:
    def __init__(self) -> None:
        self.payload: dict | None = None

    async def create(self, **payload):
        self.payload = payload
        # Model a provider call that is slow enough for request teardown to race
        # with it if the handler used one long-lived DB session for auth.
        await asyncio.sleep(0.05)
        message = SimpleNamespace(content="Итог по данным и вложению.", tool_calls=[])
        choice = SimpleNamespace(message=message, finish_reason="stop")
        return SimpleNamespace(choices=[choice], model="fake-model", usage=None)


class SlowClient:
    def __init__(self) -> None:
        self.completions = SlowCompletions()
        self.chat = SimpleNamespace(completions=self.completions)
        self.closed = False

    async def close(self) -> None:
        self.closed = True


def test_chat_turn_uses_open_session_and_attachments():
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
        client = SlowClient()
        ai_service = AIService(
            AIConfig(enabled=True, api_key="sk-test"),
            client=client,
        )
        ai_limiter.reset()

        try:
            async with session_factory() as db:
                user = User(
                    id="user-context",
                    username="context",
                    display_name="Context Tester",
                    role="student",
                    created_at=datetime.now(UTC),
                )
                conversation = Conversation(
                    id="conversation-context",
                    user_id=user.id,
                    title="Проверка контекста",
                )
                db.add_all([user, conversation])
                db.add(
                    AppSession(
                        id="session-context",
                        conversation_id=conversation.id,
                        app_id="data-explorer",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        algorithm_version="1.0.0",
                        current_version=1,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-context",
                        state_version=1,
                        action_name="init",
                        payload={
                            "configuration": {"filters": [], "group_by": None},
                            "aggregates": {"count": 2, "sums": {"amount": 440}},
                        },
                        ui_schema={"schema_version": "1.0", "app_id": "data-explorer", "nodes": []},
                    )
                )
                # A second app session in the same conversation: the model must
                # see it even though the canvas is on Data Explorer.
                db.add(
                    AppSession(
                        id="session-plan",
                        conversation_id=conversation.id,
                        app_id="project-planner",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        algorithm_version="1.0.0",
                        current_version=1,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-plan",
                        state_version=1,
                        action_name="init",
                        payload={
                            "tasks": [{"id": "t1", "title": "Релиз", "duration": 3}],
                            "deadline": "2026-01-31",
                        },
                        ui_schema={"schema_version": "1.0", "app_id": "project-planner", "nodes": []},
                    )
                )
                await db.commit()

            response = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Что изменилось в данных?",
                    conversation_id="conversation-context",
                    context=main.ChatAppContext(
                        app_id="data-explorer",
                        session_id="session-context",
                        state_version=1,
                    ),
                    attachments=[
                        main.ChatAttachment(name="notes.txt", text="важное наблюдение"),
                    ],
                ),
                MatchedRouter(),
                user,
                ai_service,
            )

            assert response["status"] == "matched"
            assert response["app_id"] == "data-explorer"
            assert response["session_id"] == "session-context"
            assert response["state_version"] == 1
            assert response["answer"] == "Итог по данным и вложению."

            payload = client.completions.payload
            assert payload is not None
            system_text = "\n".join(
                str(item["content"]) for item in payload["messages"] if item["role"] == "system"
            )
            # Every conversation session is visible, not only the open tab.
            assert "«Data Explorer»" in system_text
            assert "session_id=session-context" in system_text
            assert "«Project Planner»" in system_text
            assert "session_id=session-plan" in system_text
            assert '"count": 2' in system_text
            assert '"deadline": "2026-01-31"' in system_text
            user_text = payload["messages"][-1]["content"]
            assert "Что изменилось в данных?" in user_text
            assert "--- notes.txt ---" in user_text
            assert "важное наблюдение" in user_text

            async with session_factory() as db:
                history = await get_history("conversation-context", user, db)
                studio = [item for item in history["messages"] if item["role"] == "studio"]
                stored = await db.get(Message, response["assistant_message_id"])

            assert studio[-1]["content"] == "Итог по данным и вложению."
            assert stored is not None and stored.content == response["answer"]

            # A second turn proves the connection/session survived the slow call.
            follow_up = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Спасибо, что дальше?",
                    conversation_id="conversation-context",
                ),
                MatchedRouter(),
                user,
                ai_service,
            )
            assert follow_up["conversation_id"] == "conversation-context"

            # Explicit "Новая сессия" in the shell must not reopen an old one,
            # even though this conversation already has a Data Explorer session.
            fresh = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Начнём разбор данных заново.",
                    conversation_id="conversation-context",
                    context=main.ChatAppContext(
                        app_id="data-explorer",
                        session_id=None,
                        new_session=True,
                    ),
                ),
                MatchedRouter(),
                user,
                ai_service,
            )
            assert fresh["status"] == "matched"
            assert fresh["app_id"] == "data-explorer"
            assert fresh["session_id"] is None
            assert fresh["state_version"] is None
        finally:
            main.AsyncSessionLocal = original
            ai_limiter.reset()
            await engine.dispose()

    asyncio.run(scenario())


def test_context_focus_follows_the_routed_app_not_the_open_tab():
    sessions = [
        main.OpenSession(
            session_id="explorer-1",
            app_id="data-explorer",
            state_version=2,
            status="active",
            payload={"aggregates": {"count": 3}},
            dataset_filename="sales.csv",
        ),
        main.OpenSession(
            session_id="plan-1",
            app_id="project-planner",
            state_version=1,
            status="active",
            payload={"tasks": [{"id": "t1", "title": "Релиз"}], "deadline": "2026-01-31"},
        ),
    ]
    requested = main.ChatAppContext(
        app_id="data-explorer",
        session_id="explorer-1",
        state_version=2,
    )

    context = main.build_conversation_context(sessions, requested, "project-planner")

    assert context is not None
    # Both sessions are visible to the model...
    assert "session_id=explorer-1" in context
    assert "session_id=plan-1" in context
    assert "файл sales.csv" in context
    # ...but the routed app owns the full state block.
    assert "Полное состояние основной сессии «Project Planner»" in context
    assert '"deadline": "2026-01-31"' in context
    assert main.session_for_app(sessions, "project-planner", requested) is sessions[1]
    assert main.session_for_app(sessions, "research-board", requested) is None


class ChatRouter:
    """Router that finds no app intent, like a plain conversational turn."""

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-chat",
            status="chat",
            app_id=None,
            candidates=[],
            confidence=0.0,
            scores={},
            reason="no_intent_evidence",
        )


def test_new_session_request_opens_launch_state_without_calling_the_model():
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
        client = SlowClient()
        ai_service = AIService(
            AIConfig(enabled=True, api_key="sk-test"),
            client=client,
        )
        ai_limiter.reset()

        try:
            async with session_factory() as db:
                user = User(
                    id="user-new-session",
                    username="new-session",
                    display_name="New Session Tester",
                    role="student",
                    created_at=datetime.now(UTC),
                )
                conversation = Conversation(
                    id="conversation-new-session",
                    user_id=user.id,
                    title="Новое расписание",
                )
                db.add_all([user, conversation])
                db.add(
                    AppSession(
                        id="session-old-plan",
                        conversation_id=conversation.id,
                        app_id="project-planner",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        algorithm_version="1.0.0",
                        current_version=61,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-old-plan",
                        state_version=61,
                        action_name="init",
                        payload={"tasks": [{"id": "t1", "title": "Спринт #4"}]},
                        ui_schema={"schema_version": "1.0", "app_id": "project-planner", "nodes": []},
                    )
                )
                await db.commit()

            response = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Мне нужна новая сессия для нового расписания",
                    conversation_id="conversation-new-session",
                    context=main.ChatAppContext(
                        app_id="project-planner",
                        session_id="session-old-plan",
                        state_version=61,
                    ),
                ),
                ChatRouter(),
                user,
                ai_service,
            )

            # The shell must open the launch screen, not the old v61 session.
            assert response["status"] == "matched"
            assert response["app_id"] == "project-planner"
            assert response["session_id"] is None
            assert response["state_version"] is None
            assert response["inspect"]["reason"] == "new_session_intent"
            assert "новой сессии" in response["answer"]
            assert "Project Planner" in response["answer"]
            # This is an action, so no provider call and no rate-limit spend.
            assert client.completions.payload is None

            async with session_factory() as db:
                stored = await db.get(Message, response["assistant_message_id"])
            assert stored is not None and stored.content == response["answer"]
        finally:
            main.AsyncSessionLocal = original
            ai_limiter.reset()
            await engine.dispose()

    asyncio.run(scenario())


def test_requests_new_session_matches_only_explicit_phrases():
    assert main.requests_new_session("мне нужна новая сессия")
    assert main.requests_new_session("Создай новую сессию для проекта")
    assert main.requests_new_session("хочу начать сессию с нуля")
    assert not main.requests_new_session("что сейчас в текущей сессии")
    assert not main.requests_new_session("сравни данные и источники")


class ResearchBoardRouter:
    """Router that sends the turn to Research Board regardless of the tab."""

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-router",
            status="matched",
            app_id="research-board",
            candidates=["research-board"],
            confidence=1.0,
            scores={"research-board": 1.0},
            reason="test match",
        )


def test_new_session_choice_on_another_tab_does_not_block_reopening_a_session():
    """«Новая сессия» belongs to the tab it was picked on, not to the whole app."""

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
        client = SlowClient()
        ai_service = AIService(
            AIConfig(enabled=True, api_key="sk-test"),
            client=client,
        )
        ai_limiter.reset()

        try:
            async with session_factory() as db:
                user = User(
                    id="user-cross-app",
                    username="cross-app",
                    display_name="Cross App Tester",
                    role="student",
                    created_at=datetime.now(UTC),
                )
                conversation = Conversation(
                    id="conversation-cross-app",
                    user_id=user.id,
                    title="Кросс-приложение",
                )
                db.add_all([user, conversation])
                db.add(
                    AppSession(
                        id="session-board",
                        conversation_id=conversation.id,
                        app_id="research-board",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        algorithm_version="1.0.0",
                        current_version=4,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-board",
                        state_version=4,
                        action_name="init",
                        payload={"claims": [], "sources": []},
                        ui_schema={"schema_version": "1.0", "app_id": "research-board", "nodes": []},
                    )
                )
                await db.commit()

            response = await main.route_chat_message(
                main.ChatRouteRequest(
                    query="Собери доску по тепловому острову",
                    conversation_id="conversation-cross-app",
                    context=main.ChatAppContext(
                        app_id="data-explorer",
                        session_id=None,
                        state_version=None,
                        new_session=True,
                    ),
                ),
                ResearchBoardRouter(),
                user,
                ai_service,
            )

            # The flag was set for Data Explorer, so Research Board keeps its v4.
            assert response["status"] == "matched"
            assert response["app_id"] == "research-board"
            assert response["session_id"] == "session-board"
            assert response["state_version"] == 4
            assert response["inspect"]["reason"] == "test match"
        finally:
            main.AsyncSessionLocal = original
            ai_limiter.reset()
            await engine.dispose()

    asyncio.run(scenario())

