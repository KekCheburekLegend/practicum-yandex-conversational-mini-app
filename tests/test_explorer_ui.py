import copy
import json
import re
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from explorer.models import Configuration
from explorer.ui import UISchema, make_ui_schema

DATASET = {
    "columns": [
        {"name": "category", "type": "string", "nullable": False},
        {"name": "amount", "type": "number", "nullable": False},
        {"name": "qty", "type": "number", "nullable": True},
        {"name": "note", "type": "string", "nullable": True},
    ],
    "rows": [
        {"category": "книги", "amount": 100, "qty": 2, "note": None},
        {"category": "курсы", "amount": 200.0, "qty": 3, "note": "онлайн"},
        {"category": "книги", "amount": 300, "qty": None, "note": "бумага"},
    ],
}
AGGREGATES = {
    "count": 3,
    "sums": {"amount": 600.0, "qty": 5.0},
    "groups": [
        {"value": "книги", "count": 2, "sums": {"amount": 400.0, "qty": 2.0}},
        {"value": "курсы", "count": 1, "sums": {"amount": 200.0, "qty": 3.0}},
    ],
}
PROPS = {
    "text": ({"text"}, set()),
    "card": ({"title"}, set()),
    "table": ({"columns", "rows"}, set()),
    "chart": ({"title", "values"}, set()),
    "filter": ({"label", "options", "action"}, {"name"}),
    "form": ({"label", "action"}, set()),
}
CONTAINERS = {"card", "form"}
IDENTIFIER = re.compile(r"^[a-zA-Z0-9_.-]{1,100}$")


def schema():
    return make_ui_schema(DATASET, Configuration(group_by="category"), AGGREGATES)


def walk(nodes):
    for node in nodes:
        yield node
        if node["component_type"] in CONTAINERS:
            yield from walk(node["nodes"])


def nodes_of(kind):
    return [node for node in walk(schema()["nodes"]) if node["component_type"] == kind]


def test_schema_matches_renderer_contract():
    result = schema()
    assert result["schema_version"] == "1.0"
    assert result["app_id"] == "data-explorer"
    assert [node["component_type"] for node in result["nodes"]] == [
        "text", "card", "chart", "filter", "form", "form", "table",
    ]

    for node in walk(result["nodes"]):
        kind = node["component_type"]
        assert kind in PROPS
        required, optional = PROPS[kind]
        props = node["props"]
        assert required <= set(props) <= required | optional
        if kind in CONTAINERS:
            assert isinstance(node["nodes"], list)
        else:
            assert "nodes" not in node

    UISchema.model_validate(result)
    assert json.loads(json.dumps(result, ensure_ascii=False)) == result


def test_summary_card_uses_text_children_only():
    result = schema()
    source, card = result["nodes"][0], result["nodes"][1]
    assert source == {"component_type": "text", "props": {"text": "Исходные данные не изменяются"}}
    assert card["props"] == {"title": "Сводка"}
    assert card["nodes"]
    for child in card["nodes"]:
        assert child["component_type"] == "text"
        assert set(child) == {"component_type", "props"}
        assert set(child["props"]) == {"text"}
    texts = [child["props"]["text"] for child in card["nodes"]]
    assert "Записей: 3" in texts
    assert "Сумма amount: 600" in texts
    assert "Сумма qty: 5" in texts


def test_table_is_a_string_matrix():
    table = nodes_of("table")[0]
    assert set(table["props"]) == {"columns", "rows"}
    columns, rows = table["props"]["columns"], table["props"]["rows"]
    assert all(isinstance(column, str) for column in columns)
    assert all(isinstance(row, list) for row in rows)
    assert all(isinstance(cell, str) for row in rows for cell in row)
    assert rows[0] == ["книги", "100", "2", ""]
    assert rows[1] == ["курсы", "200", "3", "онлайн"]
    assert rows[2] == ["книги", "300", "", "бумага"]


def test_chart_values_are_numeric_and_bounded():
    chart = nodes_of("chart")[0]
    assert chart["props"]["title"] == "Суммы по группам"
    values = chart["props"]["values"]
    assert [item["label"] for item in values] == ["книги", "курсы"]
    assert [item["value"] for item in values] == [402, 203]
    for item in values:
        assert set(item) == {"label", "value"}
        assert isinstance(item["label"], str)
        assert isinstance(item["value"], (int, float)) and not isinstance(item["value"], bool)
        assert 0 <= item["value"] <= 1_000_000_000


def test_filters_have_options_and_identifier_actions():
    filters = nodes_of("filter")
    assert [node["props"]["action"] for node in filters] == [
        "filter_category", "what_if_multiplier", "group_by",
    ]
    for node in filters:
        props = node["props"]
        assert props["label"]
        assert props["options"] and all(isinstance(option, str) for option in props["options"])
        assert IDENTIFIER.fullmatch(props["action"])
        assert IDENTIFIER.fullmatch(props["name"])

    category, multiplier, grouping = (node["props"] for node in filters)
    assert category["options"] == ["книги", "курсы", "Все"]
    assert category["name"] == "category"
    assert multiplier["options"] == ["1.0", "1.1", "1.2", "1.5", "2.0"]
    assert multiplier["name"] == "multiplier"
    assert grouping["options"] == ["category", "note"]
    assert grouping["name"] == "group_by"


def test_forms_wrap_filter_children():
    forms = nodes_of("form")
    assert [(node["props"]["label"], node["props"]["action"]) for node in forms] == [
        ("What-if", "apply_what_if"),
        ("Группировка", "apply_grouping"),
    ]
    assert all(
        child["component_type"] == "filter"
        for node in forms
        for child in node["nodes"]
    )
    assert all(IDENTIFIER.fullmatch(node["props"]["action"]) for node in forms)


def test_empty_and_non_numeric_groups_fall_back_to_count():
    empty = make_ui_schema(DATASET, Configuration(), {"count": 0, "sums": {}, "groups": []})
    chart = next(node for node in empty["nodes"] if node["component_type"] == "chart")
    assert chart["props"]["values"] == []
    card = next(node for node in empty["nodes"] if node["component_type"] == "card")
    assert "Записей: 0" in [child["props"]["text"] for child in card["nodes"]]

    mixed = {
        "count": 7,
        "sums": {},
        "groups": [
            {"value": None, "count": 4, "sums": {}},
            {"value": "смешанная", "count": 2, "sums": {"amount": "нет", "qty": None}},
            {"value": "числа", "count": 1, "sums": {"amount": 2.5, "qty": 1}},
        ],
    }
    result = make_ui_schema(DATASET, Configuration(), mixed)
    chart = next(node for node in result["nodes"] if node["component_type"] == "chart")
    assert chart["props"]["values"] == [
        {"label": "", "value": 4.0},
        {"label": "смешанная", "value": 2.0},
        {"label": "числа", "value": 3.5},
    ]
    UISchema.model_validate(result)


def test_unknown_component_is_rejected():
    bad = copy.deepcopy(schema())
    bad["nodes"].append({"component_type": "unknown", "props": {}})
    with pytest.raises(ValidationError):
        UISchema.model_validate(bad)


def test_unknown_props_and_leaf_nodes_are_rejected():
    extra_prop = copy.deepcopy(schema())
    extra_prop["nodes"][0]["props"]["format"] = "markdown"
    with pytest.raises(ValidationError):
        UISchema.model_validate(extra_prop)

    leaf_nodes = copy.deepcopy(schema())
    leaf_nodes["nodes"][0]["nodes"] = []
    with pytest.raises(ValidationError):
        UISchema.model_validate(leaf_nodes)


def test_non_contract_value_types_are_rejected():
    chart_schema = copy.deepcopy(schema())
    chart = next(node for node in chart_schema["nodes"] if node["component_type"] == "chart")
    chart["props"]["values"][0]["value"] = "402"
    with pytest.raises(ValidationError):
        UISchema.model_validate(chart_schema)

    table_schema = copy.deepcopy(schema())
    table = next(node for node in table_schema["nodes"] if node["component_type"] == "table")
    table["props"]["rows"][0][0] = 1
    with pytest.raises(ValidationError):
        UISchema.model_validate(table_schema)
