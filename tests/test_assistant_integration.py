"""End-to-end checks for the unified assistant against PostgreSQL.

Run with a disposable migrated database:
    ASSISTANT_INTEGRATION_TESTS=1 python -m pytest tests/test_assistant_integration.py -q

The important behaviour is cross-app: the user works in one mini-app, asks the
assistant to act, and the action lands in the app the router chose — not in the
tab the canvas happened to show.
"""

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import main

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "data-explorer"
PLANNER = "/api/project-planner/sessions"


@pytest.fixture()
def api(monkeypatch, register_user):
    if os.getenv("ASSISTANT_INTEGRATION_TESTS") != "1":
        pytest.skip(
            "Set ASSISTANT_INTEGRATION_TESTS=1 against a disposable migrated "
            "PostgreSQL database"
        )

    # Deterministic routing and no external provider: this test checks the
    # orchestration, not the router corpus or a paid model.
    monkeypatch.setenv("ROUTER_BACKEND", "rule")
    monkeypatch.setenv("ENABLE_AGENT_COLLABORATION", "false")
    monkeypatch.setenv("AI_ENABLED", "false")

    with TestClient(main.app) as client:
        register_user(client)
        yield client


def _conversation_with_sessions(api) -> tuple[str, dict, dict]:
    routed = api.post("/api/v1/chat/route", json={"query": "Посчитать продажи"})
    assert routed.status_code == 200, routed.text
    conversation_id = routed.json()["conversation_id"]

    raw = (FIXTURES / "sales.csv").read_bytes()
    explorer = api.post(
        "/api/data-explorer/sessions",
        params={"filename": "sales.csv", "conversation_id": conversation_id},
        content=raw,
    )
    assert explorer.status_code == 201, explorer.text

    planner = api.post(PLANNER, json={
        "conversation_id": conversation_id,
        "input": {"kind": "fixture", "fixture": "sprint-clean"},
    })
    assert planner.status_code == 201, planner.text
    return conversation_id, explorer.json()["state"], planner.json()["state"]


def test_act_lands_in_the_routed_app_not_the_open_tab(api):
    conversation_id, explorer, planner = _conversation_with_sessions(api)

    response = api.post("/api/v1/assistant", json={
        "mode": "act",
        "query": "добавь задачу в план на 5 дней",
        "conversation_id": conversation_id,
        "context": {
            "app_id": "data-explorer",
            "session_id": explorer["session_id"],
            "state_version": explorer["state_version"],
        },
    })
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["kind"] == "action"
    assert body["app_id"] == "project-planner"
    assert body["session_id"] == planner["session_id"]
    # Collaboration is disabled in tests, so the request stops at the agent
    # boundary instead of calling a provider.
    assert body["agent"]["status"] == "disabled"


def test_follow_up_falls_back_to_the_open_session(api):
    conversation_id, _explorer, planner = _conversation_with_sessions(api)

    response = api.post("/api/v1/assistant", json={
        "mode": "act",
        "query": "сделай её на 5 дней",
        "conversation_id": conversation_id,
        "context": {
            "app_id": "project-planner",
            "session_id": planner["session_id"],
            "state_version": planner["state_version"],
        },
    })
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["kind"] == "action"
    assert body["app_id"] == "project-planner"
    assert body["session_id"] == planner["session_id"]


def test_open_command_is_navigation_without_an_agent_run(api):
    conversation_id, _explorer, planner = _conversation_with_sessions(api)

    response = api.post("/api/v1/assistant", json={
        "mode": "act",
        "query": "открой Research Board",
        "conversation_id": conversation_id,
        "context": {
            "app_id": "project-planner",
            "session_id": planner["session_id"],
            "state_version": planner["state_version"],
        },
    })
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["kind"] == "navigation"
    assert body["app_id"] == "research-board"
    assert body["agent"] is None
    assert body["reply_text"].startswith("Открываю")


def test_act_without_a_session_returns_the_launch_hint(api):
    response = api.post("/api/v1/assistant", json={
        "mode": "act",
        "query": "добавь задачу в план на 5 дней",
    })
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["kind"] == "no_session"
    assert body["app_id"] == "project-planner"
    assert body["session_id"] is None
    assert "Project Planner" in body["hint"]


def test_ask_open_command_is_navigation_too(api):
    response = api.post("/api/v1/assistant", json={
        "mode": "ask",
        "query": "открой проджект планер",
    })
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["kind"] == "navigation"
    assert body["app_id"] == "project-planner"
    assert body["agent"] is None
