"""Per-user rate limit for endpoints that call an AI provider.

The provider adapter already retries ``RateLimitError`` from upstream. This
module protects the platform itself: one account cannot spend the shared model
budget or hold request workers with concurrent/delayed generations.

The limiter is in-process (one window per worker), which matches the current
single-instance deployment. A multi-instance deployment should back the same
interface with Redis; call sites do not need to change.
"""

from __future__ import annotations

import os
import time
from collections import deque
from threading import Lock
from typing import Callable

from fastapi import HTTPException

DEFAULT_LIMIT_PER_MINUTE = 30
WINDOW_SECONDS = 60.0


def _env_limit() -> int:
    raw = os.getenv("AI_RATE_LIMIT_PER_MINUTE", str(DEFAULT_LIMIT_PER_MINUTE))
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_LIMIT_PER_MINUTE
    return value if value > 0 else DEFAULT_LIMIT_PER_MINUTE


class SlidingWindowLimiter:
    """Allow at most ``limit`` events per ``window_seconds`` for one key."""

    def __init__(
        self,
        limit: int,
        window_seconds: float = WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window_seconds = window_seconds
        self._clock = clock
        self._events: dict[str, deque[float]] = {}
        self._lock = Lock()

    def _prune(self, key: str, now: float) -> deque[float]:
        events = self._events.setdefault(key, deque())
        cutoff = now - self.window_seconds
        while events and events[0] <= cutoff:
            events.popleft()
        return events

    def check(self, key: str) -> int | None:
        """Record an event or return seconds to wait before the next one."""

        with self._lock:
            now = self._clock()
            events = self._prune(key, now)
            if len(events) >= self.limit:
                retry_after = max(1, int(self.window_seconds - (now - events[0])))
                return retry_after
            events.append(now)
            return None

    def reset(self, key: str | None = None) -> None:
        with self._lock:
            if key is None:
                self._events.clear()
            else:
                self._events.pop(key, None)


ai_limiter = SlidingWindowLimiter(_env_limit())


def enforce_ai_rate_limit(user: object) -> None:
    """Raise ``429`` when the current user exhausted the AI budget."""

    key = str(getattr(user, "id", None) or "anonymous")
    retry_after = ai_limiter.check(key)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail=(
                "Слишком много ИИ-запросов: лимит "
                f"{ai_limiter.limit} в минуту. Повторите через {retry_after} с."
            ),
            headers={"Retry-After": str(retry_after)},
        )


__all__ = [
    "DEFAULT_LIMIT_PER_MINUTE",
    "SlidingWindowLimiter",
    "ai_limiter",
    "enforce_ai_rate_limit",
]
