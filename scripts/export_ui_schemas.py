"""Export real backend UI schemas as JSON fixtures for the frontend contract test.

Run from the repository root:
    python scripts/export_ui_schemas.py
"""

from __future__ import annotations

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from explorer.analysis import calculate  # noqa: E402
from explorer.dataset import parse_dataset  # noqa: E402
from explorer.models import Configuration  # noqa: E402
from explorer.ui import make_ui_schema as explorer_ui  # noqa: E402
from project_planner.model import (  # noqa: E402
    Plan,
    StateEnvelope as PlannerEnvelope,
)
from project_planner.ui import ui_schema as planner_ui  # noqa: E402
from research_board.models import (  # noqa: E402
    Board,
    StateEnvelope as BoardEnvelope,
)
from research_board.ui import ui_schema as board_ui  # noqa: E402

FIXTURES = ROOT / "fixtures"
OUTPUT = ROOT / "frontend" / "src" / "contract" / "backendSchemas.json"


def main() -> None:
    explorer_raw = (FIXTURES / "data-explorer" / "sales.csv").read_bytes()
    explorer_dataset = parse_dataset("sales.csv", explorer_raw)
    explorer_config = Configuration()
    explorer_schema = explorer_ui(
        explorer_dataset,
        explorer_config,
        calculate(explorer_dataset, explorer_config),
    )

    planner_plan = Plan.model_validate_json(
        (FIXTURES / "project-planner" / "web-release.json").read_text(encoding="utf-8")
    )
    planner_schema = planner_ui(
        PlannerEnvelope(
            session_id="contract-planner",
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
            session_id="contract-board",
            state_version=1,
            payload=board,
            updated_at=datetime.now(UTC),
        ),
        "Все",
    )

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(
        json.dumps(
            {
                "data-explorer": explorer_schema,
                "project-planner": planner_schema,
                "research-board": board_schema,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {OUTPUT}")


if __name__ == "__main__":
    main()
