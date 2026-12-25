import os
import logging

from core import config
from collections.abc import AsyncGenerator
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.ext.asyncio import (
    AsyncEngine, AsyncSession,
    create_async_engine, async_sessionmaker)


logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


SQL_ECHO = os.getenv("SQL_ECHO", "false").lower() == "true"

app_engine: AsyncEngine = create_async_engine(
    config.POSTGRES_URL,
    echo=SQL_ECHO,
    hide_parameters=True,
    pool_pre_ping=True,
    pool_size=10,
    max_overflow=10,
    pool_timeout=5.0,
    pool_recycle=1800,
    pool_use_lifo=True,
    connect_args={
        "command_timeout": 10,
        "server_settings": {"idle_in_transaction_session_timeout": "10000"},
    },
)

heavy_engine: AsyncEngine = create_async_engine(
    config.POSTGRES_URL,
    echo=SQL_ECHO,
    hide_parameters=True,
    pool_pre_ping=True,
    pool_size=3,
    max_overflow=2,
    pool_timeout=15.0,
    pool_recycle=1800,
    pool_use_lifo=True,
    connect_args={
        "command_timeout": 60,
    },
)

AsyncSessionLocal = async_sessionmaker(
    bind=app_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=True
)

HeavySessionLocal = async_sessionmaker(
    bind=heavy_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def _safe_rollback(session: AsyncSession) -> None:
    """Roll back without masking the handler error.

    A long external call (ИИ-провайдер, выгрузка файла) can outlive
    ``idle_in_transaction_session_timeout``, and Postgres closes the connection
    while the request still holds it.  The rollback then raises
    ``InterfaceError``, which used to replace the real ``HTTPException`` and
    turn a clean 502/504 into a 500 with a huge traceback.
    """

    try:
        await session.rollback()
    except Exception:
        logger.warning(
            "Не удалось откатить сессию БД; соединение будет отброшено",
            exc_info=True,
        )
        try:
            session.invalidate()
        except Exception:
            logger.debug("Не удалось инвалидировать сессию БД", exc_info=True)


async def _safe_close(session: AsyncSession) -> None:
    try:
        await session.close()
    except Exception:
        logger.warning("Не удалось закрыть сессию БД", exc_info=True)


# использовать для легковесных ручек
async def get_db() -> AsyncGenerator[AsyncSession, None]:
    session = AsyncSessionLocal()
    try:
        yield session
    except Exception:
        await _safe_rollback(session)
        raise
    finally:
        await _safe_close(session)


# для тяжелых ручек
async def get_heavy_db() -> AsyncGenerator[AsyncSession, None]:
    session = HeavySessionLocal()
    try:
        yield session
    except Exception:
        await _safe_rollback(session)
        raise
    finally:
        await _safe_close(session)
