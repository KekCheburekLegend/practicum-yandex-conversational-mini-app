"""PostgreSQL integration tests for Project Planner confirmations and handoff.

Run with a disposable migrated database:
    PLANNER_INTEGRATION_TESTS=1 python -m pytest tests/test_project_planner_integration.py -q
"""

import os

import pytest
from fastapi.testclient import TestClient

from backend import main
from router.neural import RouteOutcome

BASE = "/api/project-planner/sessions"


@pytest.fixture()
<<<<<<< HEAD
def api(monkeypatch):
=======
def api(monkeypatch, register_user):
>>>>>>> dev
    if os.getenv("PLANNER_INTEGRATION_TESTS") != "1":
        pytest.skip("Set PLANNER_INTEGRATION_TESTS=1 against a disposable migrated PostgreSQL database")

    class TestRouter:
        def __init__(self, **kwargs):
            pass

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id="project-planner",
                candidates=["project-planner"],
                confidence=1.0,
                scores={"project-planner": 1.0},
                reason="test router",
            )

    monkeypatch.setattr(main, "OnnxE5Router", TestRouter)
    with TestClient(main.app) as client:
<<<<<<< HEAD
        assert client.post("/api/v1/auth/guest").status_code == 201
=======
        register_user(client)
>>>>>>> dev
        yield client


def test_confirmation_audit_conflict_and_handoff(api):
    routed = api.post("/api/v1/chat/route", json={"query": "Спланировать спринт"})
    assert routed.status_code == 200
    conversation_id = routed.json()["conversation_id"]

    created = api.post(BASE, json={
        "conversation_id": conversation_id,
        "input": {"kind": "fixture", "fixture": "sprint-clean"},
    })
    assert created.status_code == 201, created.text
    state = created.json()["state"]
    assert state["state_version"] == 1
    url = f"{BASE}/{state['session_id']}"

    updated = api.post(f"{url}/actions", json={
        "expected_version": 1,
        "operation": {
            "action": "update_task",
            "task": {
                "id": "s1",
                "title": "Обновлённая задача",
                "assignee": "ML-Engineer",
                "duration_days": 5,
            },
        },
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()["state"]["state_version"] == 2

    pending = api.post(f"{url}/actions", json={
        "expected_version": 2,
        "operation": {"action": "delete_task", "task_id": "s1"},
    })
    assert pending.status_code == 202, pending.text
    confirmation_id = pending.json()["confirmation"]["id"]

    stale = api.post(f"{url}/confirmations/{confirmation_id}", json={
        "decision": "approve",
        "expected_version": 1,
    })
    assert stale.status_code == 409

    approved = api.post(f"{url}/confirmations/{confirmation_id}", json={
        "decision": "approve",
        "expected_version": 2,
    })
    assert approved.status_code == 200, approved.text
    assert approved.json()["state"]["state_version"] == 3
    assert "s1" not in {task["id"] for task in approved.json()["state"]["payload"]["tasks"]}

    stale_action = api.post(f"{url}/actions", json={
        "expected_version": 2,
        "operation": {"action": "set_deadline", "target_deadline_day": 20},
    })
    assert stale_action.status_code == 409

    replay = api.post(f"{url}/confirmations/{confirmation_id}", json={
        "decision": "approve",
        "expected_version": 2,
    })
    assert replay.status_code == 409

    audit = api.get(f"{url}/audit").json()["events"]
    assert [event["event"] for event in audit] == ["executed"]
    assert audit[0]["operation"]["action"] == "delete_task"

    handoff = api.post("/api/v1/runtime/handoff", json={
        "app_id": "project-planner",
        "session_id": state["session_id"],
        "version": 3,
    })
    assert handoff.status_code == 200, handoff.text
    body = handoff.json()
    assert body["state_version"] == 3
    assert body["result"]["critical_path"]
    assert "s1" not in {task["id"] for task in body["result"]["tasks"]}

    history = api.get(f"/api/v1/conversations/{conversation_id}/history")
    assert history.status_code == 200
    studio = [item for item in history.json()["messages"] if item["role"] == "studio"]
    assert len(studio) == 1
    assert studio[0]["handoff_payload"]["app_id"] == "project-planner"
