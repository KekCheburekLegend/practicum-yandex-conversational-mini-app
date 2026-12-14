"""Shared router contract.

The router is deliberately small: one synchronous ``route`` call.  Both the
ONNX implementation and the offline rule-based baseline satisfy this protocol,
so the API layer and the factory can depend on the contract instead of a
concrete model.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable


@dataclass
class RouteOutcome:
    """Result of a routing decision.

    ``status`` is one of:

    * ``"matched"`` — ``app_id`` is set and ``candidates == [app_id]``;
    * ``"manual_selection"`` — ``app_id`` is ``None`` and ``candidates``
      contains the two apps offered to the user;
    * ``"chat"`` — no mini-app is needed; the chat shell answers with text.

    ``scores`` always includes the ``"unknown"`` label so callers can inspect
    how much evidence was missing.
    """

    status: str  # "matched" | "manual_selection" | "chat"
    app_id: str | None
    candidates: list[str]
    confidence: float
    scores: dict[str, float]
    reason: str
    model_version: str = "e5-small-attn-int8-hf"


@runtime_checkable
class RouterProtocol(Protocol):
    """Minimal interface implemented by every router backend."""

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        """Route *query*, optionally using an attached dataset as a hint."""
        ...
