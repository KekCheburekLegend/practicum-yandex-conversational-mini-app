"""Агент не должен «удалять задачи», когда просят начать новую сессию."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from api import agents
from registry.catalog import build_registry


class AgentReached(Exception):
    """Маркер: запрос дошёл до выбора агента, то есть намерение не сработало."""


class HubStub:
    enabled = True

    def resolve(self, agent_id: str | None):
        raise AgentReached


def test_collaborate_returns_new_session_directive_without_calling_provider(monkeypatch):
    def fail_rate_limit(user):  # pragma: no cover - guard
        raise AssertionError("команда оболочки не должна тратить лимит ИИ")

    monkeypatch.setattr(agents, "enforce_ai_rate_limit", fail_rate_limit)

    response = asyncio.run(
        agents.collaborate_with_agent(
            agents.CollaborateRequest(
                app_id="project-planner",
                session_id="session-plan",
                expected_version=11,
                user_instruction="нужна новая сессия",
            ),
            SimpleNamespace(),  # request: не используется на этом пути
            build_registry(),
            SimpleNamespace(id="user-1"),
            HubStub(),
        )
    )

    assert response.status == "new_session"
    assert response.state_version == 11
    assert "Project Planner" in response.reply_text
    assert "новой сессии" in response.reply_text
    assert response.proposed_operations == []


def test_collaborate_does_not_misread_a_question_about_the_current_session(monkeypatch):
    # Обычный вопрос должен идти дальше по обычному пути (к агенту), а не
    # открывать экран запуска.
    import pytest

    monkeypatch.setattr(agents, "enforce_ai_rate_limit", lambda user: None)

    async def no_user_connection(user_id, session_factory=None):
        return None

    monkeypatch.setattr(agents, "get_active_connection", no_user_connection)

    with pytest.raises(AgentReached):
        asyncio.run(
            agents.collaborate_with_agent(
                agents.CollaborateRequest(
                    app_id="project-planner",
                    session_id="session-plan",
                    expected_version=11,
                    user_instruction="что сейчас в текущей сессии?",
                ),
                SimpleNamespace(),
                build_registry(),
                SimpleNamespace(id="user-1"),
                HubStub(),
            )
        )
