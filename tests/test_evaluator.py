"""The offline evaluator is part of the acceptance surface and must stay green."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_evaluator():
    spec = importlib.util.spec_from_file_location(
        "miniapp_evaluator",
        ROOT / "scripts" / "evaluate.py",
    )
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    # Dataclasses resolve their annotations through ``sys.modules``.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_evaluator_report_has_no_failures():
    evaluator = _load_evaluator()
    checks = evaluator.collect_checks()
    failures = [check for check in checks if not check.ok]
    assert not failures, "\n".join(
        f"{check.name}: {check.detail}" for check in failures
    )
    assert len(checks) >= 14
