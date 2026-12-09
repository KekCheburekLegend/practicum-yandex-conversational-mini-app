import os

from core import config
from collections.abc import AsyncGenerator
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.ext.asyncio import (
    AsyncEngine, AsyncSession,
    create_async_engine, async_sessionmaker)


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


# использовать для легковесных ручек
async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


# для тяжелых ручек
async def get_heavy_db() -> AsyncGenerator[AsyncSession, None]:
    async with HeavySessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
