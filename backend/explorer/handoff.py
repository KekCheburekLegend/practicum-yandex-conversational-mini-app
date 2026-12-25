"""Structured handoff result for a Data Explorer state version."""

from __future__ import annotations

from typing import Any


def build_result(
    session: Any,
    state: Any,
    conversation_id: str,
    dataset: Any = None,
) -> dict[str, Any]:
    payload = state.payload or {}
    result: dict[str, Any] = {
        "configuration": payload.get("configuration", {}),
        "aggregates": payload.get("aggregates", {}),
    }
    if dataset is not None:
        result["dataset"] = {
            "dataset_id": dataset.id,
            "filename": dataset.filename,
            "sha256": dataset.sha256,
            "algorithm_version": session.algorithm_version,
        }
    return result


__all__ = ["build_result"]
