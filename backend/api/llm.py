"""API пользовательских LLM-подключений и выбора активной модели."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AsyncSessionLocal, get_db
from core.rate_limit import enforce_ai_rate_limit
from core.security import CurrentUserDep
from models.tables import LlmConnection, UserLlmPreference
from services.ai_client import AIConfig
from services.llm_connections import (
    LLMKeyError,
    MAX_CONNECTIONS_PER_USER,
    build_ai_config,
    decrypt_api_key,
    encrypt_api_key,
    invalidate_connection_services,
    mask_api_key,
    probe_ai_config,
    utcnow,
    validate_base_url,
)

router = APIRouter(prefix="/api/v1/llm", tags=["llm"])


class LlmConnectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    base_url: str = Field(min_length=1, max_length=512)
    model: str = Field(min_length=1, max_length=256)
    api_key: str | None = Field(default=None, max_length=4096)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1, le=128_000)
    extra_body: dict[str, Any] | None = None


class LlmConnectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    base_url: str | None = Field(default=None, min_length=1, max_length=512)
    model: str | None = Field(default=None, min_length=1, max_length=256)
    api_key: str | None = Field(default=None, max_length=4096)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1, le=128_000)
    extra_body: dict[str, Any] | None = None


class LlmConnectionOut(BaseModel):
    id: str
    name: str
    base_url: str
    model: str
    api_key_masked: str | None = None
    has_api_key: bool = False
    temperature: float | None = None
    max_tokens: int | None = None
    extra_body: dict[str, Any] | None = None
    is_active: bool = False
    created_at: str | None = None
    updated_at: str | None = None


class StudioModelInfo(BaseModel):
    enabled: bool
    model: str
    base_url: str | None = None


class LlmConnectionsResponse(BaseModel):
    connections: list[LlmConnectionOut]
    active_connection_id: str | None = None
    studio: StudioModelInfo


class PreferenceRequest(BaseModel):
    connection_id: str | None = None


class PreferencesResponse(BaseModel):
    active_connection_id: str | None = None


class LlmConnectionTestRequest(BaseModel):
    connection_id: str | None = None
    base_url: str | None = Field(default=None, max_length=512)
    model: str | None = Field(default=None, max_length=256)
    api_key: str | None = Field(default=None, max_length=4096)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1, le=128_000)
    extra_body: dict[str, Any] | None = None


class LlmConnectionTestResponse(BaseModel):
    ok: bool
    latency_ms: float
    model: str | None = None
    supports_tools: bool | None = None
    error: str | None = None


def _default_config(request: Request) -> AIConfig | None:
    service = getattr(request.app.state, "ai_service", None)
    config = getattr(service, "config", None)
    return config if isinstance(config, AIConfig) else None


def _studio_info(request: Request) -> StudioModelInfo:
    service = getattr(request.app.state, "ai_service", None)
    config = getattr(service, "config", None)
    if not isinstance(config, AIConfig):
        return StudioModelInfo(enabled=False, model="не настроена", base_url=None)
    return StudioModelInfo(
        enabled=bool(getattr(service, "enabled", False)),
        model=config.model,
        base_url=config.base_url,
    )


def _connection_out(connection: LlmConnection, active_id: str | None) -> LlmConnectionOut:
    api_key: str | None = None
    if connection.api_key_encrypted:
        try:
            api_key = decrypt_api_key(connection.api_key_encrypted)
        except LLMKeyError:
            api_key = None
    return LlmConnectionOut(
        id=connection.id,
        name=connection.name,
        base_url=connection.base_url,
        model=connection.model,
        api_key_masked=mask_api_key(api_key),
        has_api_key=bool(connection.api_key_encrypted),
        temperature=connection.temperature,
        max_tokens=connection.max_tokens,
        extra_body=connection.extra_body,
        is_active=connection.id == active_id,
        created_at=connection.created_at.isoformat() if connection.created_at else None,
        updated_at=connection.updated_at.isoformat() if connection.updated_at else None,
    )


async def _validate_url(base_url: str) -> tuple[str, bool]:
    try:
        return await validate_base_url(base_url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


async def _require_owned(
    db: AsyncSession,
    user_id: str,
    connection_id: str,
) -> LlmConnection:
    result = await db.execute(
        select(LlmConnection).where(
            LlmConnection.id == connection_id,
            LlmConnection.user_id == user_id,
        )
    )
    connection = result.scalar_one_or_none()
    if connection is None:
        raise HTTPException(status_code=404, detail="Подключение не найдено")
    return connection


async def _active_id(db: AsyncSession, user_id: str) -> str | None:
    preference = await db.get(UserLlmPreference, user_id)
    return preference.connection_id if preference is not None else None


@router.get("/connections", response_model=LlmConnectionsResponse)
async def list_connections(
    request: Request,
    current_user: CurrentUserDep,
    db: AsyncSession = Depends(get_db),
):
    active_id = await _active_id(db, current_user.id)
    result = await db.execute(
        select(LlmConnection)
        .where(LlmConnection.user_id == current_user.id)
        .order_by(LlmConnection.created_at.asc(), LlmConnection.id.asc())
    )
    connections = list(result.scalars().all())
    if active_id and not any(item.id == active_id for item in connections):
        active_id = None
    return LlmConnectionsResponse(
        connections=[_connection_out(item, active_id) for item in connections],
        active_connection_id=active_id,
        studio=_studio_info(request),
    )


@router.post("/connections", response_model=LlmConnectionOut, status_code=201)
async def create_connection(
    payload: LlmConnectionCreate,
    current_user: CurrentUserDep,
    db: AsyncSession = Depends(get_db),
):
    name = payload.name.strip()
    model = payload.model.strip()
    if not name or not model:
        raise HTTPException(status_code=422, detail="Название и модель обязательны")

    base_url, is_local = await _validate_url(payload.base_url)
    api_key = (payload.api_key or "").strip()
    if not api_key and not is_local:
        raise HTTPException(status_code=422, detail="Укажите API-ключ провайдера")

    count = await db.scalar(
        select(func.count())
        .select_from(LlmConnection)
        .where(LlmConnection.user_id == current_user.id)
    )
    if (count or 0) >= MAX_CONNECTIONS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=f"Можно добавить не более {MAX_CONNECTIONS_PER_USER} подключений",
        )

    connection = LlmConnection(
        user_id=current_user.id,
        name=name,
        base_url=base_url,
        model=model,
        api_key_encrypted=encrypt_api_key(api_key) if api_key else None,
        temperature=payload.temperature,
        max_tokens=payload.max_tokens,
        extra_body=payload.extra_body,
    )
    db.add(connection)
    await db.commit()
    await db.refresh(connection)
    return _connection_out(connection, await _active_id(db, current_user.id))


@router.patch("/connections/{connection_id}", response_model=LlmConnectionOut)
async def update_connection(
    connection_id: str,
    payload: LlmConnectionUpdate,
    current_user: CurrentUserDep,
    db: AsyncSession = Depends(get_db),
):
    connection = await _require_owned(db, current_user.id, connection_id)
    fields = payload.model_fields_set

    if "name" in fields:
        name = (payload.name or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="Название не может быть пустым")
        connection.name = name

    if "model" in fields:
        model = (payload.model or "").strip()
        if not model:
            raise HTTPException(status_code=422, detail="Модель не может быть пустой")
        connection.model = model

    if "base_url" in fields:
        if not (payload.base_url or "").strip():
            raise HTTPException(status_code=422, detail="Укажите base_url провайдера")
        effective_url = payload.base_url or ""
    else:
        effective_url = connection.base_url
    base_url, is_local = await _validate_url(effective_url)
    connection.base_url = base_url

    if "api_key" in fields and payload.api_key is not None and payload.api_key.strip():
        connection.api_key_encrypted = encrypt_api_key(payload.api_key)
    if not connection.api_key_encrypted and not is_local:
        raise HTTPException(status_code=422, detail="Укажите API-ключ провайдера")

    if "temperature" in fields:
        connection.temperature = payload.temperature
    if "max_tokens" in fields:
        connection.max_tokens = payload.max_tokens
    if "extra_body" in fields:
        connection.extra_body = payload.extra_body

    connection.updated_at = utcnow()
    await db.commit()
    await db.refresh(connection)
    await invalidate_connection_services(connection.id)
    return _connection_out(connection, await _active_id(db, current_user.id))


@router.delete("/connections/{connection_id}", status_code=204)
async def delete_connection(
    connection_id: str,
    current_user: CurrentUserDep,
    db: AsyncSession = Depends(get_db),
):
    connection = await _require_owned(db, current_user.id, connection_id)
    await db.execute(
        update(UserLlmPreference)
        .where(UserLlmPreference.connection_id == connection.id)
        .values(connection_id=None, updated_at=utcnow())
    )
    await db.delete(connection)
    await db.commit()
    await invalidate_connection_services(connection_id)
    return Response(status_code=204)


@router.put("/preferences", response_model=PreferencesResponse)
async def set_preference(
    payload: PreferenceRequest,
    current_user: CurrentUserDep,
    db: AsyncSession = Depends(get_db),
):
    if payload.connection_id is not None:
        await _require_owned(db, current_user.id, payload.connection_id)

    preference = await db.get(UserLlmPreference, current_user.id)
    if preference is None:
        preference = UserLlmPreference(
            user_id=current_user.id,
            connection_id=payload.connection_id,
        )
        db.add(preference)
    else:
        preference.connection_id = payload.connection_id
        preference.updated_at = utcnow()
    await db.commit()
    return PreferencesResponse(active_connection_id=payload.connection_id)


@router.post("/connections/test", response_model=LlmConnectionTestResponse)
async def test_connection(
    payload: LlmConnectionTestRequest,
    request: Request,
    current_user: CurrentUserDep,
):
    enforce_ai_rate_limit(current_user)

    connection: LlmConnection | None = None
    if payload.connection_id:
        async with AsyncSessionLocal() as db:
            connection = await _require_owned(db, current_user.id, payload.connection_id)

    base_url_raw = (payload.base_url or "").strip() or (
        connection.base_url if connection is not None else ""
    )
    model = (payload.model or "").strip() or (
        connection.model if connection is not None else ""
    )
    if not base_url_raw or not model:
        raise HTTPException(status_code=422, detail="Укажите base_url и модель")

    base_url, is_local = await _validate_url(base_url_raw)

    api_key = (payload.api_key or "").strip()
    if not api_key and connection is not None:
        try:
            api_key = decrypt_api_key(connection.api_key_encrypted)
        except LLMKeyError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not api_key and not is_local:
        raise HTTPException(status_code=422, detail="Укажите API-ключ провайдера")

    fields = payload.model_fields_set

    def pick(name: str, stored: Any) -> Any:
        return getattr(payload, name) if name in fields else stored

    defaults = _default_config(request)
    temperature = pick("temperature", connection.temperature if connection else None)
    max_tokens = pick("max_tokens", connection.max_tokens if connection else None)
    extra_body = pick("extra_body", connection.extra_body if connection else None)
    timeout = defaults.timeout_seconds if defaults is not None else 30.0

    config = build_ai_config(
        base_url=base_url,
        model=model,
        api_key=api_key,
        name=connection.name if connection is not None else None,
        temperature=temperature,
        max_tokens=max_tokens,
        extra_body=extra_body,
        defaults=defaults or AIConfig(),
        timeout_seconds=min(timeout, 20.0),
        max_retries=0,
    )
    result = await probe_ai_config(config)
    return LlmConnectionTestResponse(
        ok=result.ok,
        latency_ms=result.latency_ms,
        model=result.model,
        supports_tools=result.supports_tools,
        error=result.error,
    )
