"""Teardown of request-scoped DB sessions must not mask the real error.

A slow ИИ-провайдер может пережить ``idle_in_transaction_session_timeout``:
Postgres закрывает соединение, пока запрос ещё держит его, и ``rollback()``
падает с ``InterfaceError``.  Раньше это заменяло исходный 502/504 на 500 с
огромным трейсбеком (см. ``asyncpg.InterfaceError: cannot call
Transaction.rollback(): the underlying connection is closed``).
"""

from __future__ import annotations

import asyncio
import inspect

import pytest

from api import agents
from core import database


class BrokenSession:
    """A session whose connection was closed by the server mid-request."""

    def __init__(self) -> None:
        self.rolled_back = False
        self.closed = False
        self.invalidated = False

    async def rollback(self) -> None:
        self.rolled_back = True
        raise RuntimeError("connection is closed")

    async def close(self) -> None:
        self.closed = True
        raise RuntimeError("connection is closed")

    def invalidate(self) -> None:
        self.invalidated = True


class WorkingSession:
    def __init__(self) -> None:
        self.rolled_back = False
        self.closed = False

    async def rollback(self) -> None:
        self.rolled_back = True

    async def close(self) -> None:
        self.closed = True


@pytest.mark.parametrize(
    ("factory_name", "dependency_name"),
    [("AsyncSessionLocal", "get_db"), ("HeavySessionLocal", "get_heavy_db")],
)
def test_broken_connection_does_not_replace_handler_error(
    monkeypatch: pytest.MonkeyPatch,
    factory_name: str,
    dependency_name: str,
) -> None:
    session = BrokenSession()
    monkeypatch.setattr(database, factory_name, lambda: session)
    dependency = getattr(database, dependency_name)

    async def scenario() -> None:
        agen = dependency()
        assert await agen.__anext__() is session
        with pytest.raises(RuntimeError, match="boom"):
            await agen.athrow(RuntimeError("boom"))

    asyncio.run(scenario())

    # The original error propagated, and the poisoned session was discarded
    # rather than returned to the pool.
    assert session.rolled_back is True
    assert session.invalidated is True
    assert session.closed is True


@pytest.mark.parametrize(
    ("factory_name", "dependency_name"),
    [("AsyncSessionLocal", "get_db"), ("HeavySessionLocal", "get_heavy_db")],
)
def test_clean_session_is_closed_on_success(
    monkeypatch: pytest.MonkeyPatch,
    factory_name: str,
    dependency_name: str,
) -> None:
    session = WorkingSession()
    monkeypatch.setattr(database, factory_name, lambda: session)
    dependency = getattr(database, dependency_name)

    async def scenario() -> None:
        agen = dependency()
        assert await agen.__anext__() is session
        with pytest.raises(StopAsyncIteration):
            await agen.__anext__()

    asyncio.run(scenario())
    assert session.closed is True
    assert session.rolled_back is False


def test_collaborate_does_not_hold_a_request_session_during_the_ai_call() -> None:
    """Guard the fix for the InterfaceError traceback.

    The endpoint used ``Depends(get_db)`` only to resolve a fallback
    ``conversation_id`` before the model call.  That kept a transaction open for
    the whole AI call, so Postgres killed it and teardown replaced the real
    timeout error with a 500.
    """

    assert "db" not in inspect.signature(agents.collaborate_with_agent).parameters
