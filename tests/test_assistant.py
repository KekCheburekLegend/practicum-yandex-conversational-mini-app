"""Unified assistant: routing first, then answer or act.

Covers the two behaviours that made the chat confusing in practice:

* an explicit "open <app>" command is navigation and must not be sent to the
  model or to the single-session agent;
* ``/chat/route`` can resolve a turn without paying for a chat answer, which is
  what the assistant endpoint uses before running the agent.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from backend import main
from core.database import Base
from core.intent import requests_open_app
from models.tables import User
from router.neural import RouteOutcome


class ManualRoute:
    """Router that is unsure, like «переключись на доску» in production."""

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        return RouteOutcome(
            model_version="test-router",
            status="manual_selection",
            app_id=None,
            candidates=["research-board", "data-explorer"],
            confidence=0.65,
            scores={"research-board": 0.648, "unknown": 0.1766, "data-explorer": 0.0877},
            reason="low_margin",
        )


class ChatRoute:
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


class ExplodingAIService:
    """The model must never be reached on a navigation or `answer=False` turn."""

    enabled = True

    class config:  # noqa: N801 - mirrors AIService.config
        system_prompt = "test"
        max_history_messages = 10

    async def complete(self, *args, **kwargs):  # pragma: no cover - guard
        raise AssertionError("модель не должна вызываться для навигации")


class RecordingAIService:
    enabled = True

    class config:  # noqa: N801 - mirrors AIService.config
        system_prompt = "test"
        max_history_messages = 10

    def __init__(self) -> None:
        self.calls = 0

    async def complete(self, messages, tool_choice=None):
        self.calls += 1

        class Completion:
            content = "Ответ модели."

        return Completion()


def _sqlite_factory():
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    return engine, async_sessionmaker(engine, expire_on_commit=False)


async def _seed_user(session_factory) -> User:
    async with session_factory() as db:
        user = User(
            id="user-assistant",
            username="assistant-tester",
            display_name="Assistant Tester",
            role="student",
            created_at=datetime.now(UTC),
        )
        db.add(user)
        await db.commit()
    return user


@pytest.mark.parametrize(
    "text",
    [
        "открой проджект планер",
        "откройте Research Board",
        "переключись на доску",
        "покажи план",
        "запусти data explorer",
    ],
)
def test_open_app_commands_are_navigation(text):
    assert requests_open_app(text) is True


@pytest.mark.parametrize(
    "text",
    [
        "добавь задачу в план",
        "открой файл и добавь задачу",
        "сколько задач в плане",
        "сделай её на 5 дней",
    ],
)
def test_questions_and_actions_are_not_navigation(text):
    assert requests_open_app(text) is False


def test_open_command_promotes_the_best_known_candidate():
    async def scenario() -> None:
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original = main.AsyncSessionLocal
        main.AsyncSessionLocal = session_factory

        try:
            user = await _seed_user(session_factory)
            response = await main.route_chat_message(
                main.ChatRouteRequest(query="переключись на доску"),
                ManualRoute(),
                user,
                ExplodingAIService(),
            )
            assert response["status"] == "matched"
            assert response["app_id"] == "research-board"
            assert response["intent"] == "open_app"
            assert response["answer"] == "Открываю Research Board."
        finally:
            main.AsyncSessionLocal = original
            await engine.dispose()

    asyncio.run(scenario())


def test_answer_false_resolves_the_route_without_calling_the_model():
    async def scenario() -> None:
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original = main.AsyncSessionLocal
        main.AsyncSessionLocal = session_factory

        try:
            user = await _seed_user(session_factory)
            response = await main.route_chat_message(
                main.ChatRouteRequest(query="Привет! Расскажи анекдот.", answer=False),
                ChatRoute(),
                user,
                ExplodingAIService(),
            )
            assert response["status"] == "chat"
            assert response["answer"] is None
            assert response["intent"] == "question"
        finally:
            main.AsyncSessionLocal = original
            await engine.dispose()

    asyncio.run(scenario())


def test_answer_true_still_answers_a_chat_turn():
    async def scenario() -> None:
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original = main.AsyncSessionLocal
        main.AsyncSessionLocal = session_factory

        try:
            user = await _seed_user(session_factory)
            ai = RecordingAIService()
            response = await main.route_chat_message(
                main.ChatRouteRequest(query="Привет! Расскажи анекдот."),
                ChatRoute(),
                user,
                ai,
            )
            assert response["answer"] == "Ответ модели."
            assert ai.calls == 1
        finally:
            main.AsyncSessionLocal = original
            await engine.dispose()

    asyncio.run(scenario())


def test_assistant_new_session_is_a_shell_action():
    decision = main.decide_assistant_turn(
        {"intent": "new_session", "status": "matched", "app_id": "project-planner"},
        "act",
        None,
    )
    assert decision["kind"] == "new_session"
    assert decision["session_id"] is None


def test_assistant_navigation_does_not_run_the_agent():
    decision = main.decide_assistant_turn(
        {
            "intent": "open_app",
            "status": "matched",
            "app_id": "research-board",
            "session_id": "session-1",
            "state_version": 3,
        },
        "act",
        None,
    )
    assert decision["kind"] == "navigation"
    assert decision["session_id"] == "session-1"


def test_assistant_ask_keeps_the_old_chat_behaviour():
    decision = main.decide_assistant_turn(
        {"intent": "question", "status": "matched", "app_id": "project-planner"},
        "ask",
        None,
    )
    assert decision["kind"] == "answer"


def test_assistant_act_targets_the_routed_session():
    decision = main.decide_assistant_turn(
        {
            "intent": "question",
            "status": "matched",
            "app_id": "project-planner",
            "session_id": "session-9",
            "state_version": 12,
        },
        "act",
        None,
    )
    assert decision == {
        "kind": "action",
        "app_id": "project-planner",
        "session_id": "session-9",
        "state_version": 12,
        "hint": None,
    }


def test_assistant_act_without_a_session_returns_the_launch_hint():
    decision = main.decide_assistant_turn(
        {"intent": "question", "status": "matched", "app_id": "project-planner"},
        "act",
        None,
    )
    assert decision["kind"] == "no_session"
    assert decision["app_id"] == "project-planner"
    assert "Project Planner" in decision["hint"]


def test_assistant_act_falls_back_to_the_open_session_for_a_follow_up():
    context = main.ChatAppContext(
        app_id="project-planner",
        session_id="session-open",
        state_version=4,
    )
    decision = main.decide_assistant_turn(
        {"intent": "question", "status": "chat", "app_id": None},
        "act",
        context,
    )
    assert decision["kind"] == "action"
    assert decision["session_id"] == "session-open"
    # The browser copy may be stale; the server resolves the current version.
    assert decision["state_version"] is None


def test_assistant_act_without_context_asks_the_user_to_pick_an_app():
    decision = main.decide_assistant_turn(
        {"intent": "question", "status": "manual_selection", "app_id": None},
        "act",
        None,
    )
    assert decision["kind"] == "manual_selection"
    assert decision["hint"] == main.ASSISTANT_NO_APP_HINT
