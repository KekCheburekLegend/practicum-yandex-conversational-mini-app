"""Offline evaluator for the Conversational Mini-App Studio.

Run from the repository root:

    python scripts/evaluate.py
    python scripts/evaluate.py --json

The report covers the acceptance axes from the customer requirements: routing
accuracy, routing safety, schema validity, state round-trip and six product
scenarios.  It uses offline fixtures and does not need PostgreSQL, ONNX
artifacts or a running server.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from explorer.analysis import InvalidConfiguration, calculate  # noqa: E402
from explorer.dataset import parse_dataset  # noqa: E402
from explorer.models import Configuration, Filter, WhatIf  # noqa: E402
from explorer.ui import make_ui_schema as explorer_ui  # noqa: E402
from project_planner.model import Plan  # noqa: E402
from project_planner.model import StateEnvelope as PlannerEnvelope  # noqa: E402
from project_planner.planner import PlanAssessment  # noqa: E402
from project_planner.ui import ui_schema as planner_ui  # noqa: E402
from research_board.board import BoardAssessment  # noqa: E402
from research_board.models import Board  # noqa: E402
from research_board.models import StateEnvelope as BoardEnvelope  # noqa: E402
from research_board.ui import ui_schema as board_ui  # noqa: E402
from router.rule_based import RuleBasedRouter  # noqa: E402

FIXTURES = ROOT / "fixtures"
CASES = ROOT / "evaluator" / "routing_cases.json"
ACCURACY_TARGET = 0.90

# Single source of truth: the renderer compiles its Ajv contract from the same
# file, so the evaluator cannot accept a component the UI rejects (or vice versa).
UI_CONTRACT = ROOT / "frontend" / "src" / "renderer" / "ui-contract.json"
_contract = json.loads(UI_CONTRACT.read_text(encoding="utf-8"))
ALLOWED_COMPONENTS = set(_contract["components"])
CONTAINER_COMPONENTS = {
    name for name, spec in _contract["components"].items() if spec.get("container")
}
REQUIRED_PROPS: dict[str, tuple[str, ...]] = {
    name: tuple(spec["required"]) for name, spec in _contract["components"].items()
}


@dataclass
class Check:
    name: str
    ok: bool
    detail: str


def load_cases() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    data = json.loads(CASES.read_text(encoding="utf-8"))
    return data["decisive"], data["safety"]


def routing_checks() -> list[Check]:
    decisive, safety = load_cases()
    router = RuleBasedRouter()

    correct = 0
    per_app: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "correct": 0})
    misses: list[str] = []
    for case in decisive:
        expected = case["expected"]
        outcome = router.route(case["query"])
        per_app[expected]["total"] += 1
        if outcome.status == "matched" and outcome.app_id == expected:
            correct += 1
            per_app[expected]["correct"] += 1
        else:
            misses.append(
                f"{case['query']!r}: ожидалось {expected}, "
                f"получено {outcome.status}/{outcome.app_id} ({outcome.reason})"
            )

    accuracy = correct / len(decisive) if decisive else 0.0
    per_app_detail = ", ".join(
        f"{app}: {stats['correct']}/{stats['total']}"
        for app, stats in sorted(per_app.items())
    )
    detail = f"{correct}/{len(decisive)} = {accuracy:.1%} (порог {ACCURACY_TARGET:.0%}); {per_app_detail}"
    if misses:
        detail += "\n  " + "\n  ".join(misses)

    unsafe: list[str] = []
    for case in safety:
        outcome = router.route(case["query"])
        if outcome.app_id is not None or outcome.status not in {"manual_selection", "chat"}:
            unsafe.append(
                f"{case['query']!r}: {outcome.status}/{outcome.app_id} ({outcome.reason})"
            )
    safety_detail = (
        "все неоднозначные/off-topic запросы не запускают приложение"
        if not unsafe
        else "\n  ".join(unsafe)
    )

    return [
        Check("routing accuracy", accuracy >= ACCURACY_TARGET, detail),
        Check("routing safety", not unsafe, safety_detail),
    ]


def build_schemas() -> dict[str, dict[str, Any]]:
    planner_plan = Plan.model_validate_json(
        (FIXTURES / "project-planner" / "web-release.json").read_text(encoding="utf-8")
    )
    planner_schema = planner_ui(
        PlannerEnvelope(
            session_id="evaluator-planner",
            state_version=1,
            payload=planner_plan,
            updated_at=datetime.now(UTC),
        )
    )

    board = Board.model_validate_json(
        (FIXTURES / "research-board" / "urban-trees.json").read_text(encoding="utf-8")
    )
    board_schema = board_ui(
        BoardEnvelope(
            session_id="evaluator-board",
            state_version=1,
            payload=board,
            updated_at=datetime.now(UTC),
        ),
        "Все",
    )

    explorer_dataset = parse_dataset(
        "sales.csv",
        (FIXTURES / "data-explorer" / "sales.csv").read_bytes(),
    )
    explorer_config = Configuration()
    explorer_schema = explorer_ui(
        explorer_dataset,
        explorer_config,
        calculate(explorer_dataset, explorer_config),
    )

    return {
        "data-explorer": explorer_schema,
        "project-planner": planner_schema,
        "research-board": board_schema,
    }


def validate_schema(schema: dict[str, Any], expected_app: str) -> list[str]:
    errors: list[str] = []
    if schema.get("schema_version") != "1.0":
        errors.append("schema_version должен быть '1.0'")
    if schema.get("app_id") != expected_app:
        errors.append(f"app_id={schema.get('app_id')!r}, ожидался {expected_app!r}")
    nodes = schema.get("nodes")
    if not isinstance(nodes, list):
        errors.append("nodes должен быть списком")
        return errors

    def walk(items: Any, path: str) -> None:
        if not isinstance(items, list):
            errors.append(f"{path}: ожидался список узлов")
            return
        for index, node in enumerate(items):
            node_path = f"{path}/{index}"
            if not isinstance(node, dict):
                errors.append(f"{node_path}: узел должен быть объектом")
                continue
            component = node.get("component_type")
            if component not in ALLOWED_COMPONENTS:
                errors.append(f"{node_path}: неизвестный компонент {component!r}")
                continue
            props = node.get("props")
            if not isinstance(props, dict):
                errors.append(f"{node_path}: props должен быть объектом")
                continue
            for prop in REQUIRED_PROPS[component]:
                if prop not in props:
                    errors.append(f"{node_path}: отсутствует props.{prop}")
            if component in CONTAINER_COMPONENTS:
                if "nodes" not in node:
                    errors.append(f"{node_path}: контейнер без nodes")
                else:
                    walk(node["nodes"], f"{node_path}/nodes")
            if component == "graph":
                graph_nodes = props.get("nodes")
                edges = props.get("edges")
                if not isinstance(graph_nodes, list) or not isinstance(edges, list):
                    errors.append(f"{node_path}: graph требует nodes и edges")
                    continue
                ids = {item.get("id") for item in graph_nodes if isinstance(item, dict)}
                for edge_index, edge in enumerate(edges):
                    if not isinstance(edge, dict):
                        errors.append(f"{node_path}/props/edges/{edge_index}: ребро не объект")
                        continue
                    for side in ("from", "to"):
                        if edge.get(side) not in ids:
                            errors.append(
                                f"{node_path}/props/edges/{edge_index}: "
                                f"{side}={edge.get(side)!r} ссылается на отсутствующий узел"
                            )

    walk(nodes, "/nodes")
    return errors


def schema_checks() -> list[Check]:
    checks: list[Check] = []
    for app_id, schema in build_schemas().items():
        errors = validate_schema(schema, app_id)
        detail = "схема соответствует allowlist и графовым инвариантам" if not errors else "\n  ".join(errors[:20])
        checks.append(Check(f"schema {app_id}", not errors, detail))
    return checks


def state_roundtrip_checks() -> list[Check]:
    checks: list[Check] = []

    planner = PlannerEnvelope(
        session_id="roundtrip-planner",
        state_version=3,
        payload=Plan.model_validate_json(
            (FIXTURES / "project-planner" / "sprint-clean.json").read_text(encoding="utf-8")
        ),
        updated_at=datetime.now(UTC),
    )
    planner_restored = PlannerEnvelope.model_validate_json(
        json.dumps(planner.model_dump(mode="json"), ensure_ascii=False)
    )
    planner_ok = (
        planner_restored.session_id == planner.session_id
        and planner_restored.state_version == 3
        and planner_restored.app_id == "project-planner"
        and len(planner_restored.payload.tasks) == len(planner.payload.tasks)
    )
    checks.append(Check("state round-trip project-planner", planner_ok, "session_id, app_id, state_version и payload сохранены"))

    board = BoardEnvelope(
        session_id="roundtrip-board",
        state_version=4,
        payload=Board.model_validate_json(
            (FIXTURES / "research-board" / "urban-trees.json").read_text(encoding="utf-8")
        ),
        updated_at=datetime.now(UTC),
    )
    board_restored = BoardEnvelope.model_validate_json(
        json.dumps(board.model_dump(mode="json"), ensure_ascii=False)
    )
    board_ok = (
        board_restored.session_id == board.session_id
        and board_restored.state_version == 4
        and board_restored.app_id == "research-board"
        and len(board_restored.payload.claims) == len(board.payload.claims)
    )
    checks.append(Check("state round-trip research-board", board_ok, "session_id, app_id, state_version и payload сохранены"))

    explorer_dataset = parse_dataset(
        "sales.csv",
        (FIXTURES / "data-explorer" / "sales.csv").read_bytes(),
    )
    explorer_config = Configuration(
        filters=[Filter(column="category", operator="eq", value="книги")],
        group_by="category",
        what_if=WhatIf(column="amount", operation="multiply", value=1.1),
    )
    explorer_state = {
        "session_id": "roundtrip-explorer",
        "app_id": "data-explorer",
        "state_version": 2,
        "payload": {
            "configuration": explorer_config.model_dump(mode="json"),
            "aggregates": calculate(explorer_dataset, explorer_config),
        },
    }
    restored = json.loads(json.dumps(explorer_state, ensure_ascii=False))
    explorer_ok = (
        restored["session_id"] == "roundtrip-explorer"
        and restored["state_version"] == 2
        and restored["payload"]["configuration"] == explorer_state["payload"]["configuration"]
        and restored["payload"]["aggregates"] == explorer_state["payload"]["aggregates"]
    )
    checks.append(Check("state round-trip data-explorer", explorer_ok, "конфигурация и агрегаты воспроизводятся из JSON"))

    return checks


def scenario_checks() -> list[Check]:
    checks: list[Check] = []
    dataset = parse_dataset(
        "sales.csv",
        (FIXTURES / "data-explorer" / "sales.csv").read_bytes(),
    )

    config = Configuration(
        filters=[Filter(column="category", operator="eq", value="книги")],
        group_by="category",
        what_if=WhatIf(column="amount", operation="multiply", value=1.1),
    )
    first = calculate(dataset, config)
    second = calculate(dataset, config)
    reproducible = first == second and first["sums"]["amount"] == 440
    checks.append(
        Check(
            "scenario data-explorer filter + what-if",
            reproducible,
            f"count={first['count']}, sum(amount)={first['sums']['amount']}, повторный расчёт совпал",
        )
    )

    try:
        calculate(
            dataset,
            Configuration(filters=[Filter(column="missing", operator="eq", value=1)]),
        )
    except InvalidConfiguration:
        invalid_ok = True
        invalid_detail = "неизвестная колонка отклонена"
    else:
        invalid_ok = False
        invalid_detail = "неизвестная колонка не была отклонена"
    checks.append(Check("scenario data-explorer invalid filter", invalid_ok, invalid_detail))

    for fixture, expected_conflict in (
        ("deadline-conflict", "deadline_overrun"),
        ("cycle-conflict", "cycle"),
    ):
        plan = Plan.model_validate_json(
            (FIXTURES / "project-planner" / f"{fixture}.json").read_text(encoding="utf-8")
        )
        assessment = PlanAssessment(plan)
        conflicts = {item.type for item in assessment.conflicts}
        checks.append(
            Check(
                f"scenario project-planner {expected_conflict}",
                expected_conflict in conflicts,
                f"конфликты: {sorted(conflicts) or 'нет'}",
            )
        )

    board = Board.model_validate_json(
        (FIXTURES / "research-board" / "urban-trees.json").read_text(encoding="utf-8")
    )
    assessment = BoardAssessment(board)
    statuses = {item.claim.id: item.status for item in assessment.claims}
    checks.append(
        Check(
            "scenario research-board unsupported claim",
            statuses.get("maintenance") == "unsupported",
            f"maintenance={statuses.get('maintenance')}",
        )
    )
    checks.append(
        Check(
            "scenario research-board contradiction",
            statuses.get("night-heat") == "disputed" and bool(assessment.open_contradictions),
            f"night-heat={statuses.get('night-heat')}, open_contradictions={len(assessment.open_contradictions)}",
        )
    )

    return checks


def contract_checks() -> list[Check]:
    detail = (
        f"schema_version={_contract.get('schema_version')}, "
        f"components={len(ALLOWED_COMPONENTS)}, контейнеры={sorted(CONTAINER_COMPONENTS)}"
    )
    return [Check("ui contract shared with renderer", _contract.get("schema_version") == "1.0", detail)]


def collect_checks() -> list[Check]:
    return [
        *routing_checks(),
        *contract_checks(),
        *schema_checks(),
        *state_roundtrip_checks(),
        *scenario_checks(),
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline evaluator for the mini-app studio")
    parser.add_argument("--json", action="store_true", help="Print the report as JSON")
    args = parser.parse_args(argv)

    checks = collect_checks()
    failures = [check for check in checks if not check.ok]

    if args.json:
        print(json.dumps(
            {
                "ok": not failures,
                "checks": [asdict(check) for check in checks],
                "summary": {"passed": len(checks) - len(failures), "total": len(checks)},
            },
            ensure_ascii=False,
            indent=2,
        ))
    else:
        print("# Evaluator report")
        for check in checks:
            print(f"- [{'PASS' if check.ok else 'FAIL'}] {check.name}: {check.detail}")
        print()
        print(f"Итого: {len(checks) - len(failures)}/{len(checks)} проверок пройдено.")

    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
