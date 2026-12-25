"""The AI budget guard is global per user and independent of the provider."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from core import rate_limit


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_sliding_window_allows_limit_then_returns_retry_after():
    clock = FakeClock()
    limiter = rate_limit.SlidingWindowLimiter(limit=2, window_seconds=60, clock=clock)

    assert limiter.check("user-1") is None
    clock.now = 10
    assert limiter.check("user-1") is None
    clock.now = 20
    assert limiter.check("user-1") == 40

    # Another user has their own window.
    assert limiter.check("user-2") is None

    clock.now = 61
    assert limiter.check("user-1") is None


def test_enforce_ai_rate_limit_raises_429_with_retry_after(monkeypatch):
    clock = FakeClock()
    limiter = rate_limit.SlidingWindowLimiter(limit=1, window_seconds=30, clock=clock)
    monkeypatch.setattr(rate_limit, "ai_limiter", limiter)
    user = SimpleNamespace(id="user-429")

    rate_limit.enforce_ai_rate_limit(user)
    clock.now = 5
    with pytest.raises(HTTPException) as caught:
        rate_limit.enforce_ai_rate_limit(user)

    assert caught.value.status_code == 429
    assert caught.value.headers["Retry-After"] == "25"
    assert "лимит 1 в минуту" in caught.value.detail
