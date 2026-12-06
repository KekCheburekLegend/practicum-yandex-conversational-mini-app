"""Database-free contract tests for bounded CSV/JSON ingestion and UI schema."""
import hashlib
from pathlib import Path

import pytest
from pydantic import ValidationError

from explorer.analysis import calculate
from explorer.dataset import InvalidDataset, MAX_BYTES, MAX_ROWS, parse_dataset
from explorer.models import Configuration
from explorer.ui import UISchema, make_ui_schema

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "data-explorer"
UI_COMPONENTS = {"text", "filter", "form", "card", "chart", "table"}


def _dataset(filename: str) -> tuple[bytes, dict]:
    raw = (FIXTURES / filename).read_bytes()
    return raw, parse_dataset(filename, raw)


@pytest.mark.parametrize("filename", ["sales.csv", "sales.json"])
def test_valid_fixtures_have_exact_hash_and_valid_ui_schema(filename):
    raw, dataset = _dataset(filename)
    assert dataset["sha256"] == hashlib.sha256(raw).hexdigest()
    assert dataset["rows"]

    config = Configuration()
    ui = make_ui_schema(dataset, config, calculate(dataset, config))
    assert {node["component_type"] for node in ui["nodes"]} == UI_COMPONENTS
    assert len(UISchema.model_validate(ui).nodes) == len(UI_COMPONENTS)


def test_ui_schema_rejects_unknown_components_and_unexpected_props():
    _, dataset = _dataset("sales.json")
    config = Configuration()
    ui = make_ui_schema(dataset, config, calculate(dataset, config))

    polluted = {**ui, "nodes": [dict(node) for node in ui["nodes"]]}
    polluted["nodes"][0] = {"component_type": "text", "props": {"text": "ok", "html": "<script>"}}
    with pytest.raises(ValidationError):
        UISchema.model_validate(polluted)

    unknown = {**ui, "nodes": [{"component_type": "script", "props": {}}]}
    with pytest.raises(ValidationError):
        UISchema.model_validate(unknown)


def test_hash_depends_on_exact_uploaded_bytes():
    plain = b"number\n1\n"
    bom = b"\xef\xbb\xbf" + plain
    assert parse_dataset("a.csv", plain)["rows"] == parse_dataset("a.csv", bom)["rows"]
    assert parse_dataset("a.csv", plain)["sha256"] != parse_dataset("a.csv", bom)["sha256"]


def test_size_and_row_limits_at_boundary():
    assert len(parse_dataset("a.csv", b"x\n" + b"1\n" * MAX_ROWS)["rows"]) == MAX_ROWS
    with pytest.raises(InvalidDataset):
        parse_dataset("a.csv", b"x\n" + b"1\n" * (MAX_ROWS + 1))
    with pytest.raises(InvalidDataset):
        parse_dataset("a.csv", b"x\n" + b"1" * MAX_BYTES)


@pytest.mark.parametrize(("filename", "raw"), [
    ("a.csv", b"a,a\n1,2\n"),
    ("a.csv", b"a,\n1,2\n"),
    ("a.csv", b"a,b\n1\n"),
    ("a.csv", b"a,b\n1,2,3\n"),
    ("a.csv", b""),
    ("a.json", b"{}"),
    ("a.json", b'[{"a":1},{"b":2}]'),
    ("a.json", b'[{"a":1,"a":2}]'),
    ("a.json", b'[{"a":{"b":2}}]'),
])
def test_invalid_dataset_shapes_are_rejected(filename, raw):
    with pytest.raises(InvalidDataset):
        parse_dataset(filename, raw)


def test_csv_values_are_data_not_code():
    raw = b"a\n=1+1\n"
    dataset = parse_dataset("x.csv", raw)
    assert dataset["rows"] == [{"a": "=1+1"}]
    assert dataset["columns"] == [{"name": "a", "type": "string", "nullable": False}]

    json_dataset = parse_dataset("x.json", b'[{"a":"=1+1"}]')
    assert json_dataset["rows"] == [{"a": "=1+1"}]
    assert json_dataset["columns"] == [{"name": "a", "type": "string", "nullable": False}]


def test_csv_preserves_leading_zero_identifiers_and_empty_cells():
    dataset = parse_dataset("x.csv", b"code,amount\n007,\n")
    assert dataset["rows"] == [{"code": "007", "amount": None}]
    assert dataset["columns"] == [
        {"name": "code", "type": "string", "nullable": False},
        {"name": "amount", "type": "empty", "nullable": True},
    ]
