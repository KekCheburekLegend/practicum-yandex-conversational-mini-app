import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace

import asyncpg
import pytest
from fastapi.testclient import TestClient

from backend import main
from core.rate_limit import ai_limiter
from router.neural import RouteOutcome
from services.ai_client import AIConfig, AIService, get_ai_service

ROOT = Path(__file__).resolve().parents[1]
EXPLORER = "/api/data-explorer/sessions"


@pytest.fixture
def api(monkeypatch, register_user):
    if os.getenv("RUNTIME_INTEGRATION_TESTS") != "1":
        pytest.skip("Set RUNTIME_INTEGRATION_TESTS=1 against a disposable migrated PostgreSQL database")

    class TestRouter:
        def __init__(self, **kwargs):
            pass

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id="data-explorer",
                candidates=["data-explorer"],
                confidence=1.0,
                scores={"data-explorer": 1.0},
                reason="test router",
            )

    monkeypatch.setattr(main, "OnnxE5Router", TestRouter)
    with TestClient(main.app) as client:
        register_user(client)
        yield client


def test_handoff_persists_message_and_is_idempotent(api):
    routed = api.post("/api/v1/chat/route", json={"query": "Посчитать продажи"})
    assert routed.status_code == 200
    conversation_id = routed.json()["conversation_id"]

    created = api.post(
        EXPLORER,
        params={"fixture": "sales.csv", "conversation_id": conversation_id},
    )
    assert created.status_code == 201, created.text
    session_id = created.json()["state"]["session_id"]

    saved = api.put(
        f"{EXPLORER}/{session_id}",
        json={
            "expected_version": 1,
            "configuration": {
                "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
                "group_by": "category",
                "what_if": {"column": "amount", "operation": "multiply", "value": 1.1},
            },
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["state"]["state_version"] == 2

    handoff = api.post(
        "/api/v1/runtime/handoff",
        json={"app_id": "data-explorer", "session_id": session_id, "version": 2},
    )
    assert handoff.status_code == 200, handoff.text
    body = handoff.json()
    assert body["state_version"] == 2
    assert body["result"]["aggregates"]["sums"]["amount"] == 440
    assert body["message_id"] > 0

    repeated = api.post(
        "/api/v1/runtime/handoff",
        json={"app_id": "data-explorer", "session_id": session_id, "version": 2},
    )
    assert repeated.status_code == 200
    assert repeated.json()["message_id"] == body["message_id"]

    async def read_message():
        from core.config import POSTGRES_URL

        conn = await asyncpg.connect(POSTGRES_URL.replace("postgresql+asyncpg", "postgresql", 1))
        try:
            return await conn.fetchrow(
                "SELECT role, app_session_id, state_version, handoff_payload "
                "FROM messages WHERE id = $1",
                body["message_id"],
            )
        finally:
            await conn.close()

    row = asyncio.run(read_message())
    assert row is not None
    assert row["role"] == "studio"
    assert row["app_session_id"] == session_id
    assert row["state_version"] == 2
    payload = row["handoff_payload"]
    if isinstance(payload, str):
        payload = json.loads(payload)
    assert payload["result"]["aggregates"]["sums"]["amount"] == 440

    history = api.get(f"/api/v1/conversations/{conversation_id}/history")
    assert history.status_code == 200, history.text
    studio_messages = [
        item for item in history.json()["messages"]
        if item["role"] == "studio" and item["handoff_payload"] is not None
    ]
    assert len(studio_messages) == 1
    assert studio_messages[0]["app_session_id"] == session_id
    assert studio_messages[0]["state_version"] == 2
    assert studio_messages[0]["handoff_payload"]["result"]["aggregates"]["sums"]["amount"] == 440


def test_planner_handoff_persists_domain_result(api):
    routed = api.post("/api/v1/chat/route", json={"query": "Спланировать релиз"})
    assert routed.status_code == 200
    conversation_id = routed.json()["conversation_id"]

    created = api.post(
        "/api/project-planner/sessions",
        json={
            "conversation_id": conversation_id,
            "input": {"kind": "fixture", "fixture": "sprint-clean"},
        },
    )
    assert created.status_code == 201, created.text
    session_id = created.json()["state"]["session_id"]

    handoff = api.post(
        "/api/v1/runtime/handoff",
        json={"app_id": "project-planner", "session_id": session_id, "version": 1},
    )
    assert handoff.status_code == 200, handoff.text
    body = handoff.json()
    assert body["app_id"] == "project-planner"
    assert body["state_version"] == 1
    assert body["result"]["critical_path"]
    assert isinstance(body["result"]["tasks"], list)
    assert isinstance(body["result"]["conflicts"], list)

    history = api.get(f"/api/v1/conversations/{conversation_id}/history")
    assert history.status_code == 200, history.text
    studio_messages = [
        item for item in history.json()["messages"]
        if item["role"] == "studio" and item["handoff_payload"] is not None
    ]
    assert len(studio_messages) == 1
    assert studio_messages[0]["handoff_payload"]["app_id"] == "project-planner"


def test_research_board_handoff_persists_domain_result(api):
    routed = api.post("/api/v1/chat/route", json={"query": "Собери research board"})
    assert routed.status_code == 200
    conversation_id = routed.json()["conversation_id"]

    created = api.post(
        "/api/research-board/sessions",
        json={
            "conversation_id": conversation_id,
            "input": {"kind": "fixture", "fixture": "urban-trees"},
        },
    )
    assert created.status_code == 201, created.text
    session_id = created.json()["state"]["session_id"]

    handoff = api.post(
        "/api/v1/runtime/handoff",
        json={"app_id": "research-board", "session_id": session_id, "version": 1},
    )
    assert handoff.status_code == 200, handoff.text
    body = handoff.json()
    assert body["app_id"] == "research-board"
    assert body["state_version"] == 1
    assert {claim["id"] for claim in body["result"]["confirmed_claims"]} == {"summer-heat"}
    assert {claim["id"] for claim in body["result"]["unsourced_claims"]} == {"maintenance"}
    assert [link["id"] for link in body["result"]["unresolved_contradictions"]] == ["night-contradiction"]

    history = api.get(f"/api/v1/conversations/{conversation_id}/history")
    assert history.status_code == 200, history.text
    studio_messages = [
        item for item in history.json()["messages"]
        if item["role"] == "studio" and item["handoff_payload"] is not None
    ]
    assert len(studio_messages) == 1
    assert studio_messages[0]["handoff_payload"]["app_id"] == "research-board"


def test_delete_conversation_route_is_mounted_at_prefix():
    """The delete route must not double the router prefix (regression guard)."""
    paths = set(main.app.openapi()["paths"])
    assert "/api/v1/conversations/{conversation_id}" in paths
    assert "/api/v1/conversations/api/v1/conversations/{conversation_id}" not in paths
    operations = main.app.openapi()["paths"]["/api/v1/conversations/{conversation_id}"]
    assert "delete" in operations


def test_delete_conversation_removes_it(api):
    """Regression: the DELETE route must mount at the router prefix.

    The decorator previously repeated ``/api/v1/conversations`` on top of the
    router prefix, so the endpoint lived at a doubled path and every real
    delete answered 404 even though the conversation was listed.
    """
    routed = api.post("/api/v1/chat/route", json={"query": "Посчитать продажи"})
    assert routed.status_code == 200
    conversation_id = routed.json()["conversation_id"]

    listed = {item["id"] for item in api.get("/api/v1/conversations").json()["conversations"]}
    assert conversation_id in listed

    deleted = api.delete(f"/api/v1/conversations/{conversation_id}")
    assert deleted.status_code == 204, deleted.text

    remaining = {item["id"] for item in api.get("/api/v1/conversations").json()["conversations"]}
    assert conversation_id not in remaining

    assert api.delete(f"/api/v1/conversations/{conversation_id}").status_code == 404


def test_chat_turn_resolves_open_session_and_attachments_on_a_slow_provider(api):
    """Automated acceptance E2E for the chat -> app context turn.

    The browser only sends ids; the backend must load the canonical state,
    wrap it plus the attachment as untrusted data, survive a slow provider and
    persist the answer so the next history request sees it.
    """

    routed = api.post("/api/v1/chat/route", json={"query": "Посчитать продажи"})
    assert routed.status_code == 200, routed.text
    conversation_id = routed.json()["conversation_id"]

    created = api.post(
        EXPLORER,
        params={"fixture": "sales.csv", "conversation_id": conversation_id},
    )
    assert created.status_code == 201, created.text
    session_id = created.json()["state"]["session_id"]

    class SlowCompletions:
        def __init__(self) -> None:
            self.payload = None

        async def create(self, **payload):
            self.payload = payload
            await asyncio.sleep(0.05)
            message = SimpleNamespace(content="Готово: данные и вложение учтены.", tool_calls=[])
            choice = SimpleNamespace(message=message, finish_reason="stop")
            return SimpleNamespace(choices=[choice], model="fake-model", usage=None)

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SlowCompletions()),
        closed=False,
        close=lambda: None,
    )

    async def close() -> None:
        client.closed = True

    client.close = close
    service = AIService(AIConfig(enabled=True, api_key="sk-test"), client=client)
    main.app.dependency_overrides[get_ai_service] = lambda: service
    ai_limiter.reset()
    try:
        answer = api.post(
            "/api/v1/chat/route",
            json={
                "query": "Сравни с тем, что открыто",
                "conversation_id": conversation_id,
                "context": {
                    "app_id": "data-explorer",
                    "session_id": session_id,
                    "state_version": 1,
                },
                "attachments": [{"name": "notes.txt", "text": "строка про книги"}],
            },
        )
        assert answer.status_code == 200, answer.text
        body = answer.json()
        assert body["answer"] == "Готово: данные и вложение учтены."
        assert body["session_id"] == session_id
        assert body["state_version"] >= 1

        payload = client.chat.completions.payload
        system_text = "\n".join(
            str(item["content"]) for item in payload["messages"] if item["role"] == "system"
        )
        assert "«Data Explorer»" in system_text
        assert f"session_id={session_id}" in system_text
        user_text = payload["messages"][-1]["content"]
        assert "--- notes.txt ---" in user_text
        assert "строка про книги" in user_text

        history = api.get(f"/api/v1/conversations/{conversation_id}/history")
        assert history.status_code == 200, history.text
        studio = [item for item in history.json()["messages"] if item["role"] == "studio"]
        assert studio[-1]["content"] == "Готово: данные и вложение учтены."
        assert studio[-1]["inspect"]["status"] == "matched"
    finally:
        main.app.dependency_overrides.pop(get_ai_service, None)
        ai_limiter.reset()
