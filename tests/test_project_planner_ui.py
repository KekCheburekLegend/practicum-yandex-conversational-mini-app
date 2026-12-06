import re
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from project_planner.model import Plan, StateEnvelope  # noqa: E402
from project_planner.planner import PlanAssessment  # noqa: E402
from project_planner.ui import ui_schema  # noqa: E402

FIXTURES = ROOT / "fixtures" / "project-planner"
COMPONENTS = {
    "text", "card", "table", "chart", "filter", "form", "timeline", "source-link", "graph",
}
CONTAINERS = {"card", "form"}
IDENTIFIER = re.compile(r"^[a-zA-Z0-9_.-]+$")
HTML = re.compile(r"<\s*/?\s*[a-zA-Z][^>]*>")


def build_schema(fixture: str) -> tuple[Plan, dict]:
    plan = Plan.model_validate_json((FIXTURES / f"{fixture}.json").read_text(encoding="utf-8"))
    state = StateEnvelope(
        session_id="test-session",
        state_version=1,
        payload=plan,
        updated_at=datetime.now(UTC),
    )
    return plan, ui_schema(state)


def assert_text(value: str, path: str) -> None:
    assert isinstance(value, str), f"{path}: expected string, got {type(value).__name__}"
    assert not HTML.search(value), f"{path}: HTML is not allowed"


def assert_identifier(value: str, path: str) -> None:
    assert_text(value, path)
    assert IDENTIFIER.fullmatch(value), f"{path}: invalid identifier {value!r}"


def assert_props(props: dict, required: set[str], optional: set[str] = frozenset(), path: str = "") -> None:
    assert isinstance(props, dict), f"{path}: props must be an object"
    missing = required - props.keys()
    extra = props.keys() - required - optional
    assert not missing, f"{path}: missing props {sorted(missing)}"
    assert not extra, f"{path}: unsupported props {sorted(extra)}"


def assert_graph(node: dict, path: str) -> None:
    props = node["props"]
    assert_props(props, {"nodes", "edges"}, {"title"}, f"{path}/props")
    if "title" in props:
        assert_text(props["title"], f"{path}/props/title")

    graph_nodes = props["nodes"]
    graph_edges = props["edges"]
    assert isinstance(graph_nodes, list), f"{path}/props/nodes: expected list"
    assert isinstance(graph_edges, list), f"{path}/props/edges: expected list"

    ids: set[str] = set()
    for index, graph_node in enumerate(graph_nodes):
        item_path = f"{path}/props/nodes/{index}"
        assert isinstance(graph_node, dict), f"{item_path}: expected object"
        assert set(graph_node) <= {"id", "label", "x", "y", "critical", "conflict"}, (
            f"{item_path}: unsupported graph node fields {sorted(set(graph_node) - {'id', 'label', 'x', 'y', 'critical', 'conflict'})}"
        )
        assert {"id", "label"} <= graph_node.keys(), f"{item_path}: id and label are required"
        assert_identifier(graph_node["id"], f"{item_path}/id")
        assert_text(graph_node["label"], f"{item_path}/label")
        assert graph_node["id"] not in ids, f"{item_path}: duplicate node id {graph_node['id']!r}"
        ids.add(graph_node["id"])
        for coordinate in ("x", "y"):
            if coordinate in graph_node:
                value = graph_node[coordinate]
                assert isinstance(value, (int, float)) and not isinstance(value, bool), (
                    f"{item_path}/{coordinate}: expected number"
                )
        for flag in ("critical", "conflict"):
            if flag in graph_node:
                assert isinstance(graph_node[flag], bool), f"{item_path}/{flag}: expected boolean"

    for index, edge in enumerate(graph_edges):
        item_path = f"{path}/props/edges/{index}"
        assert isinstance(edge, dict), f"{item_path}: expected object"
        assert {"from", "to"} <= edge.keys(), f"{item_path}: from and to are required"
        assert set(edge) <= {"from", "to", "label"}, (
            f"{item_path}: unsupported edge fields {sorted(set(edge) - {'from', 'to', 'label'})}"
        )
        assert edge["from"] in ids, f"{item_path}: unknown source id {edge['from']!r}"
        assert edge["to"] in ids, f"{item_path}: unknown target id {edge['to']!r}"
        if "label" in edge:
            assert_text(edge["label"], f"{item_path}/label")


def assert_node(node: dict, path: str) -> None:
    assert isinstance(node, dict), f"{path}: node must be an object"
    assert set(node) <= {"component_type", "props", "nodes"}, (
        f"{path}: unsupported node fields {sorted(set(node) - {'component_type', 'props', 'nodes'})}"
    )
    component_type = node.get("component_type")
    assert component_type in COMPONENTS, f"{path}: unsupported component_type {component_type!r}"
    assert isinstance(node.get("props"), dict), f"{path}: props must be an object"

    if component_type in CONTAINERS:
        assert isinstance(node.get("nodes"), list), f"{path}: container must have a nodes array"
    else:
        assert "nodes" not in node, f"{path}: non-container must not have a nodes field"

    props = node["props"]
    if component_type == "text":
        assert_props(props, {"text"}, path=f"{path}/props")
        assert_text(props["text"], f"{path}/props/text")
    elif component_type == "card":
        assert_props(props, {"title"}, path=f"{path}/props")
        assert_text(props["title"], f"{path}/props/title")
    elif component_type == "table":
        assert_props(props, {"columns", "rows"}, path=f"{path}/props")
        columns = props["columns"]
        rows = props["rows"]
        assert isinstance(columns, list) and columns, f"{path}/props/columns: expected non-empty list"
        assert all(isinstance(column, str) for column in columns), f"{path}/props/columns: strings required"
        assert isinstance(rows, list), f"{path}/props/rows: expected list"
        for row_index, row in enumerate(rows):
            row_path = f"{path}/props/rows/{row_index}"
            assert isinstance(row, list), f"{row_path}: expected list"
            assert all(isinstance(cell, str) for cell in row), f"{row_path}: strings required"
    elif component_type == "chart":
        assert_props(props, {"title", "values"}, path=f"{path}/props")
        assert_text(props["title"], f"{path}/props/title")
        assert isinstance(props["values"], list), f"{path}/props/values: expected list"
        for value_index, value in enumerate(props["values"]):
            value_path = f"{path}/props/values/{value_index}"
            assert isinstance(value, dict), f"{value_path}: expected object"
            assert set(value) == {"label", "value"}, f"{value_path}: label and value required"
            assert_text(value["label"], f"{value_path}/label")
            assert isinstance(value["value"], (int, float)) and not isinstance(value["value"], bool), (
                f"{value_path}/value: expected number"
            )
    elif component_type == "filter":
        assert_props(props, {"label", "options", "action"}, {"name"}, f"{path}/props")
        assert_text(props["label"], f"{path}/props/label")
        assert isinstance(props["options"], list) and props["options"], f"{path}/props/options: expected non-empty list"
        assert all(isinstance(option, str) for option in props["options"]), f"{path}/props/options: strings required"
        assert_identifier(props["action"], f"{path}/props/action")
        if "name" in props:
            assert_identifier(props["name"], f"{path}/props/name")
    elif component_type == "form":
        assert_props(props, {"label", "action"}, path=f"{path}/props")
        assert_text(props["label"], f"{path}/props/label")
        assert_identifier(props["action"], f"{path}/props/action")
    elif component_type == "timeline":
        assert_props(props, {"items"}, path=f"{path}/props")
        assert isinstance(props["items"], list), f"{path}/props/items: expected list"
        for item_index, item in enumerate(props["items"]):
            item_path = f"{path}/props/items/{item_index}"
            assert isinstance(item, dict), f"{item_path}: expected object"
            assert set(item) == {"date", "text"}, f"{item_path}: exactly date and text are required"
            assert_text(item["date"], f"{item_path}/date")
            assert_text(item["text"], f"{item_path}/text")
    elif component_type == "source-link":
        assert_props(props, {"label", "href"}, path=f"{path}/props")
        assert_text(props["label"], f"{path}/props/label")
        assert isinstance(props["href"], str), f"{path}/props/href: expected string"
    elif component_type == "graph":
        assert_graph(node, path)

    for index, child in enumerate(node.get("nodes", [])):
        assert_node(child, f"{path}/nodes/{index}")


def collect_nodes(nodes: list[dict], path: str = "/nodes") -> list[tuple[str, dict]]:
    collected: list[tuple[str, dict]] = []
    for index, node in enumerate(nodes):
        node_path = f"{path}/{index}"
        assert_node(node, node_path)
        collected.append((node_path, node))
        collected.extend(collect_nodes(node.get("nodes", []), f"{node_path}/nodes"))
    return collected


@pytest.mark.parametrize("fixture", ["web-release", "sprint-clean"])
def test_fixture_schema_matches_renderer_contract(fixture: str) -> None:
    plan, schema = build_schema(fixture)
    assessment = PlanAssessment(plan)

    assert schema["schema_version"] == "1.0"
    assert schema["app_id"] == "project-planner"
    assert isinstance(schema["nodes"], list)

    nodes = collect_nodes(schema["nodes"])
    components = [node["component_type"] for _, node in nodes]
    assert "graph" in components
    assert "timeline" in components

    graph_nodes = [node for _, node in nodes if node["component_type"] == "graph"]
    assert len(graph_nodes) == 1
    graph = graph_nodes[0]
    assert "nodes" not in graph
    assert {item["id"] for item in graph["props"]["nodes"]} == {task.id for task in plan.tasks}
    assert len(graph["props"]["edges"]) == len(plan.dependencies)

    timeline = next(node for _, node in nodes if node["component_type"] == "timeline")
    assert "nodes" not in timeline
    assert len(timeline["props"]["items"]) == len(assessment.scheduled)

    table = next(node for _, node in nodes if node["component_type"] == "table")
    assert "nodes" not in table
    assert table["props"]["columns"] == ["ID", "Задача", "Исполнитель", "Старт", "Финиш", "Резерв", "Критическая"]
    assert len(table["props"]["rows"]) == len(assessment.scheduled)


def test_filter_and_forms_match_expected_actions() -> None:
    _, schema = build_schema("web-release")
    nodes = collect_nodes(schema["nodes"])

    filters = [node for _, node in nodes if node["component_type"] == "filter"]
    assert len(filters) == 1
    assert filters[0]["props"] == {
        "label": "Задачи",
        "options": ["Все", "Только конфликты", "Критический путь"],
        "action": "filter_tasks",
    }

    forms = {node["props"]["action"]: node for _, node in nodes if node["component_type"] == "form"}
    assert set(forms) == {"add_task", "update_task", "add_dependency", "set_deadline", "handoff", "export"}
    assert all(form["nodes"] == [] for form in forms.values())


def test_conflict_fixture_renders_conflict_card() -> None:
    plan, schema = build_schema("web-release")
    assessment = PlanAssessment(plan)
    assert assessment.conflicts

    nodes = collect_nodes(schema["nodes"])
    conflict_card = next(
        node for _, node in nodes
        if node["component_type"] == "card" and node["props"]["title"] == "Конфликты расписания"
    )
    assert conflict_card["nodes"]
    assert all(child["component_type"] == "text" for child in conflict_card["nodes"])

    texts = [child["props"]["text"] for child in conflict_card["nodes"]]
    assert len(texts) == len(assessment.conflicts)
    for conflict in assessment.conflicts:
        assert any(conflict.message in text for text in texts)


def test_clean_fixture_reports_no_conflicts() -> None:
    plan, schema = build_schema("sprint-clean")
    assert not PlanAssessment(plan).conflicts

    nodes = collect_nodes(schema["nodes"])
    conflict_card = next(
        node for _, node in nodes
        if node["component_type"] == "card" and node["props"]["title"] == "Конфликты расписания"
    )
    assert conflict_card["nodes"] == [
        {"component_type": "text", "props": {"text": "Конфликтов не обнаружено"}}
    ]
