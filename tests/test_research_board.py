import asyncio
import os
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from research_board.board import BoardAssessment, InvalidAction, apply_operation, handoff
from research_board.models import (
    APP_VERSION,
    STATE_SCHEMA_VERSION,
    ActionRequest,
    AddLink,
    Board,
    BulkDeleteLinks,
    Claim,
    ClaimAction,
    Decision,
    DeleteClaim,
    Evidence,
    EvidenceAction,
    Link,
    RemoveLink,
    Resolution,
    SetResolution,
    Source,
    SourceAction,
    StateEnvelope,
)
from research_board.storage import BoardStore, Conflict
from research_board.ui import ui_schema

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "fixtures" / "research-board" / "urban-trees.json"
BASE = "/api/research-board/sessions"


@pytest.fixture()
def board() -> Board:
    return Board.model_validate_json(FIXTURE.read_bytes())


def make_state(board: Board, version: int = 3) -> StateEnvelope:
    return StateEnvelope(
        session_id="session-1",
        state_version=version,
        payload=board,
        updated_at=datetime.now(UTC),
    )


def claim_map(board: Board) -> dict[str, object]:
    return {item.claim.id: item for item in BoardAssessment(board).claims}


def walk(nodes: list[dict]):
    for node in nodes:
        yield node
        yield from walk(node.get("nodes", []))


def test_fixture_loads_and_assesses_claims(board):
    assessment = BoardAssessment(board)
    claims = {item.claim.id: item for item in assessment.claims}

    assert claims["summer-heat"].status == "supported"
    assert claims["summer-heat"].support_ids == ["day-results"]
    assert claims["night-heat"].status == "disputed"
    assert claims["night-heat"].unresolved_ids == ["night-contradiction"]
    assert claims["maintenance"].status == "unsupported"
    assert [link.id for link in assessment.open_contradictions] == ["night-contradiction"]


def test_handoff_reports_confirmed_unsourced_and_unsupported_claims(board):
    result = handoff(make_state(board), "conversation-1")["result"]

    assert {claim["id"] for claim in result["confirmed_claims"]} == {"summer-heat"}
    assert {claim["id"] for claim in result["unsourced_claims"]} == {"maintenance"}
    assert {claim["id"] for claim in result["unsupported_claims"]} == {"night-heat", "maintenance"}
    assert [link["id"] for link in result["unresolved_contradictions"]] == ["night-contradiction"]
    assert {claim["id"]: claim["status"] for claim in result["claims"]} == {
        "summer-heat": "supported",
        "night-heat": "disputed",
        "maintenance": "unsupported",
    }


def test_apply_operation_upserts_claims_sources_and_evidence(board):
    updated = apply_operation(board, SourceAction(
        action="add_source",
        source=Source(id="city-plan", title="План города", url="https://example.org/plan"),
    ))
    updated = apply_operation(updated, EvidenceAction(
        action="add_evidence",
        evidence=Evidence(id="plan-excerpt", source_id="city-plan", excerpt="Планируется высадка деревьев."),
    ))
    updated = apply_operation(updated, ClaimAction(
        action="add_claim",
        claim=Claim(id="new-claim", text="Высадка деревьев запланирована."),
    ))
    updated = apply_operation(updated, AddLink(action="add_link", link=Link(
        id="plan-support",
        from_id="plan-excerpt",
        to_claim_id="new-claim",
        relation="supports",
    )))
    updated = apply_operation(updated, ClaimAction(
        action="update_claim",
        claim=Claim(id="new-claim", text="Высадка деревьев запланирована на весну."),
    ))

    claims = claim_map(updated)
    assert claims["new-claim"].claim.text == "Высадка деревьев запланирована на весну."
    assert claims["new-claim"].status == "supported"
    assert claims["new-claim"].support_ids == ["plan-excerpt"]
    assert {source.id for source in updated.sources} == {"street-study", "night-survey", "city-plan"}

    with pytest.raises(InvalidAction):
        apply_operation(updated, ClaimAction(
            action="add_claim",
            claim=Claim(id="new-claim", text="Duplicate"),
        ))
    with pytest.raises(InvalidAction):
        apply_operation(updated, ClaimAction(
            action="update_claim",
            claim=Claim(id="missing", text="Missing"),
        ))


def test_apply_operation_links_unlinks_resolutions_and_bulk_deletion(board):
    linked = apply_operation(board, AddLink(action="add_link", link=Link(
        id="maintenance-support",
        from_id="day-results",
        to_claim_id="maintenance",
        relation="supports",
    )))
    assert claim_map(linked)["maintenance"].status == "supported"

    unlinked = apply_operation(linked, RemoveLink(action="remove_link", link_id="maintenance-support"))
    assert claim_map(unlinked)["maintenance"].status == "unsupported"
    assert "maintenance-support" not in {link.id for link in unlinked.links}

    resolved = apply_operation(board, SetResolution(
        action="set_resolution",
        link_id="night-contradiction",
        resolution=Resolution(status="resolved", note="Противоречие проверено."),
    ))
    assert claim_map(resolved)["night-heat"].status == "unsupported"
    assert not BoardAssessment(resolved).open_contradictions

    reopened = apply_operation(resolved, SetResolution(
        action="set_resolution",
        link_id="night-contradiction",
        resolution=Resolution(status="open"),
    ))
    assert claim_map(reopened)["night-heat"].status == "disputed"

    deleted = apply_operation(board, BulkDeleteLinks(
        action="bulk_delete_links",
        link_ids=["day-support", "night-contradiction"],
    ))
    assert deleted.links == []
    assert deleted.resolutions == []

    with pytest.raises(InvalidAction):
        apply_operation(board, RemoveLink(action="remove_link", link_id="missing-link"))
    with pytest.raises(InvalidAction):
        apply_operation(board, BulkDeleteLinks(
            action="bulk_delete_links",
            link_ids=["day-support", "missing-link"],
        ))


def test_apply_operation_delete_claim_cascades_links_and_resolutions(board):
    resolved = apply_operation(board, SetResolution(
        action="set_resolution",
        link_id="night-contradiction",
        resolution=Resolution(status="resolved", note="Противоречие проверено."),
    ))
    deleted = apply_operation(resolved, DeleteClaim(action="delete_claim", claim_id="night-heat"))

    assert [link.id for link in deleted.links] == ["day-support"]
    assert deleted.resolutions == []
    assert [evidence.id for evidence in deleted.evidence] == ["day-results", "night-results"]
    assert "night-heat" not in {claim.id for claim in deleted.claims}

    with pytest.raises(InvalidAction):
        apply_operation(board, DeleteClaim(action="delete_claim", claim_id="missing-claim"))


def test_apply_operation_rejects_resolution_for_non_contradiction(board):
    with pytest.raises(ValidationError):
        apply_operation(board, SetResolution(
            action="set_resolution",
            link_id="day-support",
            resolution=Resolution(status="resolved", note="Not a contradiction."),
        ))


def test_ui_schema_uses_only_supported_component_types(board):
    schema = ui_schema(make_state(board), "Все")
    nodes = list(walk(schema["nodes"]))

    assert schema["schema_version"] == "1.0"
    assert schema["app_id"] == "research-board"
    assert {node["component_type"] for node in nodes} == {
        "card", "text", "source-link", "form", "filter",
    }


def test_ui_schema_filter_shows_only_unsourced_claims(board):
    schema = ui_schema(make_state(board), "Без источников")
    claims_card = schema["nodes"][1]
    claim_cards = [node for node in claims_card["nodes"] if node["component_type"] == "card"]

    assert [node["props"]["title"] for node in claim_cards] == [
        "Содержание новых деревьев снизит расходы города."
    ]


@pytest.mark.parametrize("payload", [
    {"title": "Duplicate", "claims": [{"id": "a", "text": "One"}, {"id": "a", "text": "Two"}]},
    {"title": "Dangling", "evidence": [{"id": "e", "source_id": "missing", "excerpt": "A"}]},
    {
        "title": "Unsafe",
        "sources": [{"id": "s", "title": "URL", "url": "javascript:alert(1)"}],
    },
    {
        "title": "Unsafe",
        "sources": [{"id": "s", "title": "URL", "url": "https://user:pass@example.org"}],
    },
    {"title": "Injected", "claims": [{"id": "a", "text": "Text", "status": "proven"}]},
    {
        "title": "Dangling resolution",
        "resolutions": [
            {"link_id": "missing", "resolution": {"status": "resolved", "note": "Reviewed"}},
        ],
    },
])
def test_invalid_board_input_is_rejected(payload):
    with pytest.raises(ValidationError):
        Board.model_validate(payload)


def test_decision_expected_version_is_optional():
    assert Decision(decision="approve").expected_version is None
    assert Decision(decision="reject", expected_version=4).expected_version == 4

    with pytest.raises(ValidationError):
        Decision(decision="approve", expected_version=0)


def test_store_apply_runs_board_operations(monkeypatch, board):
    store = BoardStore(db=None)

    async def fake_commit_action(
            *, session_id, user_id, expected_version, action_name,
            operation_dump, compute_next_payload,
    ):
        assert expected_version == 1
        assert action_name == "add_claim"
        assert operation_dump["action"] == "add_claim"
        payload = compute_next_payload(board.model_dump(mode="json"))
        session = SimpleNamespace(
            id=session_id,
            app_version=APP_VERSION,
            state_schema_version=STATE_SCHEMA_VERSION,
        )
        state = SimpleNamespace(
            state_version=2,
            payload=payload,
            created_at=datetime.now(UTC),
        )
        return session, state, None

    monkeypatch.setattr(store, "commit_action", fake_commit_action)
    request = ActionRequest(expected_version=1, operation=ClaimAction(
        action="add_claim",
        claim=Claim(id="stored-claim", text="Stored through BoardStore."),
    ))

    envelope, confirmation = asyncio.run(store.apply("session-1", "user-1", request))

    assert confirmation is None
    assert envelope.state_version == 2
    assert "stored-claim" in {claim.id for claim in envelope.payload.claims}


def test_confirmation_expected_version_is_checked_only_when_provided(monkeypatch, board):
    from research_board import app as board_app

    state = make_state(board, version=5)
    decisions = []

    class FakeStore:
        db = None

        async def get(self, session_id):
            return state, "conversation-1"

        async def decide(self, session_id, confirmation_id, request):
            decisions.append(request)
            return state, {"id": confirmation_id, "status": "executed"}

    async def fake_access(*args):
        return None

    monkeypatch.setattr(board_app, "verify_conversation_access", fake_access)
    store = FakeStore()
    user = SimpleNamespace(id="user-1")

    result = asyncio.run(board_app.confirm(
        session_id="session-1",
        confirmation_id="42",
        decision_in=Decision(decision="approve"),
        store=store,
        current_user=user,
    ))
    assert decisions[0].expected_version is None
    assert result["confirmation"]["status"] == "executed"

    with pytest.raises(Conflict):
        asyncio.run(board_app.confirm(
            session_id="session-1",
            confirmation_id="43",
            decision_in=Decision(decision="approve", expected_version=4),
            store=store,
            current_user=user,
        ))
    assert len(decisions) == 1


def test_export_confirmation_uses_approved_state_version(monkeypatch, board):
    store = BoardStore(db=None)
    session = SimpleNamespace(
        id="session-1",
        app_version=APP_VERSION,
        state_schema_version=STATE_SCHEMA_VERSION,
    )
    state = SimpleNamespace(
        state_version=7,
        payload=board.model_dump(mode="json"),
        created_at=datetime.now(UTC),
    )

    async def fake_resolve_confirmation(
            *, session_id, confirmation_id, approved, apply_approved_operation,
    ):
        assert session_id == "session-1"
        assert approved is True
        payload, extra = apply_approved_operation(state.payload, {"action": "export"})
        assert payload == state.payload
        assert extra is None
        return session, state, {
            "id": confirmation_id,
            "operation": {"action": "export"},
            "status": "executed",
        }

    monkeypatch.setattr(store, "resolve_confirmation", fake_resolve_confirmation)

    envelope, confirmation = asyncio.run(store.decide("session-1", "42", Decision(decision="approve")))

    assert envelope.state_version == 7
    assert confirmation["export"] == envelope.model_dump(mode="json")
    assert confirmation["export"]["state_version"] == 7


@pytest.fixture()
def api(monkeypatch):
    if os.getenv("RESEARCH_BOARD_INTEGRATION_TESTS") != "1":
        pytest.skip("Set RESEARCH_BOARD_INTEGRATION_TESTS=1 against a disposable migrated PostgreSQL database")

    from backend import main
    from router.neural import RouteOutcome

    class TestRouter:
        def __init__(self, **kwargs):
            pass

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id="research-board",
                candidates=["research-board"],
                confidence=1.0,
                scores={"research-board": 1.0},
                reason="test router",
            )

    monkeypatch.setattr(main, "OnnxE5Router", TestRouter)
    with TestClient(main.app) as client:
        assert client.post("/api/v1/auth/guest").status_code == 201
        yield client


def test_integrated_api_confirmation_export_and_audit(api):
    routed = api.post("/api/v1/chat/route", json={"query": "Собери research board"})
    assert routed.status_code == 200, routed.text
    conversation_id = routed.json()["conversation_id"]

    created = api.post(BASE, json={
        "conversation_id": conversation_id,
        "input": {"kind": "fixture", "fixture": "urban-trees"},
    })
    assert created.status_code == 201, created.text
    state = created.json()["state"]
    assert state["state_version"] == 1
    url = f"{BASE}/{state['session_id']}"

    updated = api.post(f"{url}/actions", json={
        "expected_version": 1,
        "operation": {
            "action": "update_claim",
            "claim": {"id": "night-heat", "text": "Ночное охлаждение требует проверки."},
        },
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()["state"]["state_version"] == 2

    pending = api.post(f"{url}/actions", json={
        "expected_version": 2,
        "operation": {"action": "delete_claim", "claim_id": "summer-heat"},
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
    assert "summer-heat" not in {
        claim["id"] for claim in approved.json()["state"]["payload"]["claims"]
    }

    export_request = api.post(f"{url}/actions", json={
        "expected_version": 3,
        "operation": {"action": "export"},
    })
    assert export_request.status_code == 202, export_request.text
    export_id = export_request.json()["confirmation"]["id"]

    exported = api.post(f"{url}/confirmations/{export_id}", json={"decision": "approve"})
    assert exported.status_code == 200, exported.text
    assert exported.json()["state"]["state_version"] == 3
    assert exported.json()["confirmation"]["export"]["state_version"] == 3
    assert exported.json()["confirmation"]["export"] == exported.json()["state"]

    replay = api.post(f"{url}/confirmations/{export_id}", json={"decision": "approve"})
    assert replay.status_code == 409

    returned = api.get(f"{url}/handoff").json()
    assert returned["state_version"] == 3
    assert {claim["id"] for claim in returned["result"]["claims"]} == {"night-heat", "maintenance"}
    assert {claim["id"] for claim in returned["result"]["unsourced_claims"]} == {"maintenance"}

    audit = api.get(f"{url}/audit").json()["events"]
    assert [event["event"] for event in audit] == ["executed", "executed"]
    assert [event["operation"]["action"] for event in audit] == ["delete_claim", "export"]
    assert all(event["session_id"] == state["session_id"] for event in audit)

    api.cookies.clear()
    assert api.get(url).status_code == 401
