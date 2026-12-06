import json
from pathlib import Path

import pytest

from models.tables import AppSession, Dataset, StateVersion
from runtime.handoff import UnsupportedApp, build_handoff

ROOT = Path(__file__).resolve().parents[1]


def data_explorer_session() -> tuple[AppSession, StateVersion, Dataset]:
    session = AppSession(
        id="session-1",
        conversation_id="conversation-1",
        dataset_id="dataset-1",
        app_id="data-explorer",
        app_version="1.0.0",
        state_schema_version="1.0",
        algorithm_version="1.2.0",
        current_version=2,
    )
    state = StateVersion(
        app_session_id="session-1",
        state_version=2,
        action_name="save_configuration",
        payload={
            "configuration": {
                "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
                "group_by": "category",
                "what_if": {"column": "amount", "operation": "multiply", "value": 1.1},
            },
            "aggregates": {"count": 2, "sums": {"amount": 440}, "groups": []},
        },
        ui_schema={"schema_version": "1.0", "app_id": "data-explorer", "nodes": []},
    )
    dataset = Dataset(
        id="dataset-1",
        conversation_id="conversation-1",
        filename="sales.csv",
        file_ext="csv",
        size_bytes=42,
        sha256="a" * 64,
        parsed_dataset={"columns": [], "rows": []},
    )
    return session, state, dataset


def test_data_explorer_handoff_contains_dataset_and_version():
    session, state, dataset = data_explorer_session()

    result = build_handoff(session, state, "conversation-1", dataset)

    assert result["app_id"] == "data-explorer"
    assert result["session_id"] == "session-1"
    assert result["conversation_id"] == "conversation-1"
    assert result["state_version"] == 2
    assert result["result"]["dataset"]["sha256"] == "a" * 64
    assert result["result"]["dataset"]["algorithm_version"] == "1.2.0"
    assert result["result"]["aggregates"]["sums"]["amount"] == 440
    assert result["result"]["configuration"]["what_if"]["value"] == 1.1


def test_project_planner_handoff_reuses_domain_result():
    session = AppSession(
        id="planner-1",
        conversation_id="conversation-2",
        app_id="project-planner",
        app_version="1.0.0",
        state_schema_version="1.0",
        current_version=3,
    )
    plan = json.loads((ROOT / "fixtures/project-planner/sprint-clean.json").read_text(encoding="utf-8"))
    state = StateVersion(
        app_session_id="planner-1",
        state_version=3,
        action_name="update_task",
        payload=plan,
        ui_schema={"schema_version": "1.0", "app_id": "project-planner", "nodes": []},
    )

    result = build_handoff(session, state, "conversation-2")

    assert result["app_id"] == "project-planner"
    assert result["state_version"] == 3
    assert result["result"]["title"] == plan["title"]
    assert result["result"]["critical_path"]
    assert isinstance(result["result"]["tasks"], list)
    assert isinstance(result["result"]["conflicts"], list)


def test_unsupported_app_is_rejected():
    session = AppSession(
        id="unknown-1",
        conversation_id="conversation-3",
        app_id="unknown",
        app_version="1.0.0",
        state_schema_version="1.0",
        current_version=1,
    )
    state = StateVersion(
        app_session_id="unknown-1",
        state_version=1,
        action_name="init",
        payload={},
        ui_schema={},
    )

    with pytest.raises(UnsupportedApp):
        build_handoff(session, state, "conversation-3")
