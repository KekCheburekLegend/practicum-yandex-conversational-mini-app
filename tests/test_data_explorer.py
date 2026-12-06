import asyncio
import hashlib
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import asyncpg
import pytest
from fastapi.testclient import TestClient

from explorer.dataset import MAX_BYTES
from explorer.ui import UISchema

SESSIONS = "/api/data-explorer/sessions"
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "data-explorer"


@pytest.fixture
def api(monkeypatch):
    if os.getenv("EXPLORER_INTEGRATION_TESTS") != "1":
        pytest.skip("Set EXPLORER_INTEGRATION_TESTS=1 against a disposable migrated PostgreSQL database")

    from backend import main
    from router.neural import RouteOutcome

    class TestRouter:
        def __init__(self, **kwargs):
            pass

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched", app_id="data-explorer", candidates=["data-explorer"],
                confidence=1.0, scores={"data-explorer": 1.0}, reason="test router",
            )

    monkeypatch.setattr(main, "OnnxE5Router", TestRouter)
    with TestClient(main.app) as client:
        assert client.post("/api/v1/auth/guest").status_code == 201
        yield client


@pytest.mark.parametrize("filename", ["sales.csv", "sales.json"])
def test_chat_route_to_explorer_with_postgres(api, filename):
    raw = (FIXTURES / filename).read_bytes()
    routed = api.post("/api/v1/chat/route", json={"query": "Посчитать продажи"})
    assert routed.status_code == 200
    conversation = routed.json()
    created = api.post(conversation["launch_endpoint"], params={
        "filename": filename, "conversation_id": conversation["conversation_id"],
    }, content=raw)
    assert created.status_code == 201
    initial = created.json()
    assert initial["state"]["conversation_id"] == conversation["conversation_id"]
    session_url = SESSIONS + "/" + initial["state"]["session_id"]
    ds = initial["state"]["payload"]["dataset"]
    assert ds["sha256"] == hashlib.sha256(raw).hexdigest()
    assert initial["state"]["payload"]["aggregates"]["sums"]["amount"] == 600
    UISchema.model_validate(initial["ui_schema"])

    config = {
        "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
        "group_by": "category",
        "what_if": {"column": "amount", "operation": "multiply", "value": 1.1},
    }
    update = {"expected_version": 1, "configuration": config}
    saved = api.put(session_url, json=update)
    assert saved.status_code == 200
    current = saved.json()
    assert current["state"]["state_version"] == 2
    assert current["state"]["payload"]["configuration"] == config
    assert current["state"]["payload"]["aggregates"]["sums"]["amount"] == 440
    assert current["data"] == initial["data"]
    assert api.get(session_url + "?version=1").json() == initial
    assert api.get(session_url + "/handoff?version=2").json() == current["state"]
    assert api.put(session_url, json=update).status_code == 409
    assert api.get(session_url).json() == current
    assert api.get(session_url + "?version=99").status_code == 404

    async def read_original():
        from core.config import POSTGRES_URL

        conn = await asyncpg.connect(POSTGRES_URL.replace("postgresql+asyncpg", "postgresql", 1))
        try:
            return await conn.fetchval("SELECT original_bytes FROM datasets WHERE id = $1", ds["dataset_id"])
        finally:
            await conn.close()

    assert asyncio.run(read_original()) == raw


@pytest.mark.parametrize("filename,raw,status", [
    ("a.csv", b"", 422), ("a.csv", b"a,a\n1,2\n", 422), ("a.csv", b"a,\n1,2\n", 422),
    ("a.csv", b"a,b\n1\n", 422), ("a.csv", b"a,b\n1,2,3\n", 422),
    ("a.csv", b'a\n"unterminated', 422), ("a.csv", b"a\n\xff", 422),
    ("a.json", b"{}", 422), ("a.json", b'[{"a":1},{"b":2}]', 422),
    ("a.json", b'[{"a":1,"a":2}]', 422), ("a.json", b'[{"a":{"b":2}}]', 422),
    ("a.json", b'[{"a":NaN}]', 422), ("a.json", br'[{"a":"\ud800"}]', 422),
    ("a.json", b'[{"a":9007199254740992}]', 422), ("a.txt", b"hello", 415),
    ("a.csv", b"a\n" + b"1" * MAX_BYTES, 413),
])
def test_invalid_upload_returns_error(api, filename, raw, status):
    response = api.post(SESSIONS, params={"filename": filename}, content=raw)
    assert response.status_code == status
    assert response.json()["detail"]


def test_multipart_upload_same_flow(api):
    raw = (FIXTURES / "sales.csv").read_bytes()
    created = api.post(SESSIONS, files={"file": ("sales.csv", raw, "text/csv")})
    assert created.status_code == 201
    initial = created.json()
    session_url = SESSIONS + "/" + initial["state"]["session_id"]
    ds = initial["state"]["payload"]["dataset"]
    assert ds["filename"] == "sales.csv"
    assert ds["sha256"] == hashlib.sha256(raw).hexdigest()
    assert initial["state"]["payload"]["aggregates"]["sums"]["amount"] == 600
    UISchema.model_validate(initial["ui_schema"])

    config = {
        "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
        "group_by": "category",
        "what_if": {"column": "amount", "operation": "multiply", "value": 1.1},
    }
    saved = api.put(session_url, json={"expected_version": 1, "configuration": config})
    assert saved.status_code == 200
    assert saved.json()["state"]["payload"]["aggregates"]["sums"]["amount"] == 440
    assert api.get(session_url + "?version=1").json() == initial


def test_upload_source_combinations_are_rejected(api):
    raw = (FIXTURES / "sales.csv").read_bytes()
    multipart = {"file": ("sales.csv", raw, "text/csv")}
    assert api.post(SESSIONS, params={"filename": "sales.csv"}, files=multipart).status_code == 422
    assert api.post(SESSIONS, params={"fixture": "sales.csv"}, files=multipart).status_code == 422
    assert api.post(SESSIONS, params={
        "filename": "sales.csv", "fixture": "sales.csv",
    }, content=b"").status_code == 422


def test_multipart_rejects_unsupported_content_type(api):
    response = api.post(SESSIONS, files={"file": ("a.csv", b"a\n1\n", "application/x-msdownload")})
    assert response.status_code == 415
    assert response.json()["detail"]


def test_direct_launch_creates_client_generated_conversation(api):
    conversation_id = str(uuid.uuid4())
    created = api.post(SESSIONS, params={
        "fixture": "sales.csv",
        "conversation_id": conversation_id,
    })
    assert created.status_code == 201, created.text
    assert created.json()["state"]["conversation_id"] == conversation_id
    assert api.get(f"/api/v1/conversations/{conversation_id}/history").status_code == 200


def test_concurrent_updates_and_conversation_permissions(api):
    assert api.post(SESSIONS, params={"fixture": "sales.csv"}, content=b"unexpected").status_code == 422
    created = api.post(SESSIONS, params={"fixture": "sales.csv"})
    assert created.status_code == 201
    state = created.json()["state"]
    url = SESSIONS + "/" + state["session_id"]
    invalid = {"expected_version": 1, "configuration": {"what_if": {"column": "category", "value": 2}}}
    assert api.put(url, json=invalid).status_code == 422
    assert api.get(url).json()["state"]["state_version"] == 1
    update = {"expected_version": 1, "configuration": {}}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: api.put(url, json=update).status_code, range(2)))
    assert sorted(results) == [200, 409]
    api.cookies.clear()
    assert api.get(url).status_code == 401
    assert api.post("/api/v1/auth/guest").status_code == 201
    assert api.get(url).status_code == 403
    assert api.put(url, json=update).status_code == 403
    assert api.get(url + "/handoff").status_code == 403
    assert api.post(SESSIONS, params={
        "fixture": "sales.json", "conversation_id": state["conversation_id"],
    }).status_code == 403
