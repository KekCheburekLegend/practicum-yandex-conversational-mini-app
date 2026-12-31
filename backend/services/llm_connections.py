"""Пользовательские подключения к LLM-провайдерам.

Хранит шифрование API-ключей, проверку base_url (включая защиту от SSRF),
сборку AIConfig поверх серверных дефолтов и кэш AIService на подключение.
Модель студии (env-конфиг) остаётся поведением по умолчанию, пока
пользователь не выбрал своё подключение.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import ipaddress
import json
import logging
import os
import socket
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from core.database import AsyncSessionLocal
from core.security import JWT_SECRET
from models.tables import LlmConnection, UserLlmPreference
from services.ai_client import AIConfig, AIError, AIRequestError, AIService

logger = logging.getLogger(__name__)

MAX_CONNECTIONS_PER_USER = 10
SERVICE_TTL_SECONDS = 1800.0
MAX_CACHED_SERVICES = 32
LOCAL_HOSTNAMES = {"localhost", "127.0.0.1", "::1", "0:0:0:0:0:0:0:1"}

PROBE_TOOL = {
    "type": "function",
    "function": {
        "name": "ping",
        "description": "Проверка поддержки инструментов провайдером.",
        "parameters": {"type": "object", "properties": {}},
    },
}


class LLMKeyError(ValueError):
    """Сохранённый ключ не удалось расшифровать."""


def _allow_private_endpoints() -> bool:
    return os.getenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def _fernet() -> Fernet:
    secret = os.getenv("LLM_SETTINGS_SECRET", "").strip() or JWT_SECRET
    key = base64.urlsafe_b64encode(hashlib.sha256(secret.encode("utf-8")).digest())
    return Fernet(key)


def encrypt_api_key(value: str | None) -> str | None:
    """Шифрует API-ключ; пустая строка превращается в NULL."""
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    return _fernet().encrypt(cleaned.encode("utf-8")).decode("ascii")


def decrypt_api_key(token: str | None) -> str:
    """Расшифровывает ключ. Пустой token — пустой ключ (например, Ollama)."""
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError) as exc:
        raise LLMKeyError(
            "Не удалось расшифровать сохранённый ключ. Введите API-ключ заново."
        ) from exc


def mask_api_key(value: str | None) -> str | None:
    """Маска для отображения ключа в UI; сам ключ наружу не отдаётся."""
    if not value:
        return None
    if len(value) <= 8:
        return "••••••"
    return f"{value[:3]}…{value[-4:]}"


def _is_internal_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def is_local_ip(ip: str) -> bool:
    try:
        return _is_internal_ip(ipaddress.ip_address(ip.split("%")[0]))
    except ValueError:
        return False


def is_local_base_url(base_url: str) -> bool:
    """Грубая эвристика для UI/проверок без DNS: localhost или IP из локальных сетей."""
    try:
        host = (urlsplit((base_url or "").strip()).hostname or "").lower()
    except ValueError:
        return False
    if host in LOCAL_HOSTNAMES:
        return True
    return is_local_ip(host)


def _parse_base_url(base_url: str) -> tuple[str, str, str, int | None]:
    raw = (base_url or "").strip()
    if not raw:
        raise ValueError("Укажите base_url провайдера")
    if len(raw) > 512:
        raise ValueError("base_url слишком длинный")
    parts = urlsplit(raw)
    if parts.scheme not in {"http", "https"}:
        raise ValueError("base_url должен начинаться с http:// или https://")
    if parts.username or parts.password:
        raise ValueError("base_url не должен содержать логин и пароль")
    if parts.fragment:
        raise ValueError("base_url не должен содержать фрагмент (#...)")
    host = (parts.hostname or "").strip()
    if not host:
        raise ValueError("В base_url не указан хост")
    path = parts.path.rstrip("/")
    normalized = urlunsplit((parts.scheme, parts.netloc, path, parts.query, ""))
    return normalized, parts.scheme, host.lower(), parts.port


async def validate_base_url(base_url: str) -> tuple[str, bool]:
    """Проверяет base_url и возвращает ``(нормализованный url, локальный ли хост)``.

    Приватные и loopback-адреса по умолчанию запрещены (SSRF): сервер ходит
    по адресу, который ввёл пользователь. Для локального Ollama/vLLM в
    разработке включите ``ALLOW_PRIVATE_LLM_ENDPOINTS=true``.
    """
    normalized, scheme, host, port = _parse_base_url(base_url)
    allow_private = _allow_private_endpoints()

    addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    try:
        addresses = [ipaddress.ip_address(host.split("%")[0])]
    except ValueError:
        if host == "localhost":
            addresses = [ipaddress.ip_address("127.0.0.1")]
        else:
            loop = asyncio.get_running_loop()
            try:
                infos = await loop.getaddrinfo(
                    host,
                    port or (443 if scheme == "https" else 80),
                    type=socket.SOCK_STREAM,
                )
            except OSError as exc:
                raise ValueError(f"Не удалось разрешить хост «{host}»") from exc
            for info in infos:
                try:
                    addresses.append(ipaddress.ip_address(str(info[4][0]).split("%")[0]))
                except ValueError:
                    continue
    if not addresses:
        raise ValueError(f"Не удалось разрешить хост «{host}»")

    internal = any(_is_internal_ip(address) for address in addresses)
    is_local = all(_is_internal_ip(address) for address in addresses)
    if internal and not allow_private:
        raise ValueError(
            "Ссылки на локальные и внутренние адреса запрещены. "
            "Для локального провайдера включите ALLOW_PRIVATE_LLM_ENDPOINTS=true на сервере."
        )
    return normalized, is_local


def _defaults_value(defaults: AIConfig | None, name: str, fallback: Any) -> Any:
    if defaults is None:
        return fallback
    value = getattr(defaults, name, None)
    return fallback if value is None else value


def build_ai_config(
    *,
    base_url: str,
    model: str,
    api_key: str | None,
    name: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    extra_body: dict[str, Any] | None = None,
    defaults: AIConfig | None = None,
    timeout_seconds: float | None = None,
    max_retries: int | None = None,
) -> AIConfig:
    """Собирает конфиг пользовательского подключения поверх серверных дефолтов."""
    base = defaults or AIConfig()
    return AIConfig(
        enabled=True,
        api_key=api_key or "local-dev",
        base_url=base_url,
        model=model,
        temperature=base.temperature if temperature is None else temperature,
        max_tokens=base.max_tokens if max_tokens is None else max_tokens,
        timeout_seconds=(
            base.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
        max_retries=base.max_retries if max_retries is None else max_retries,
        max_history_messages=base.max_history_messages,
        system_prompt=base.system_prompt,
        extra_body=extra_body or None,
        connection_name=name,
    )


def connection_to_config(
    connection: LlmConnection,
    defaults: AIConfig | None = None,
    *,
    api_key: str | None = None,
) -> AIConfig:
    if api_key is None:
        try:
            api_key = decrypt_api_key(connection.api_key_encrypted)
        except LLMKeyError:
            logger.warning("Не удалось расшифровать ключ подключения %s", connection.id)
            api_key = ""
    return build_ai_config(
        base_url=connection.base_url,
        model=connection.model,
        api_key=api_key,
        name=connection.name,
        temperature=connection.temperature,
        max_tokens=connection.max_tokens,
        extra_body=connection.extra_body,
        defaults=defaults,
    )


@dataclass
class _CachedService:
    service: AIService
    connection_id: str | None
    last_used: float


_services: dict[str, _CachedService] = {}


def _cache_key(config: AIConfig) -> str:
    payload = config.model_dump(mode="json")
    payload["api_key"] = hashlib.sha256(
        (config.api_key or "").encode("utf-8")
    ).hexdigest()
    serialized = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


async def _evict(now: float) -> None:
    expired = [
        key
        for key, item in _services.items()
        if now - item.last_used > SERVICE_TTL_SECONDS
    ]
    for key in expired:
        item = _services.pop(key, None)
        if item is not None:
            await item.service.aclose()
    while len(_services) > MAX_CACHED_SERVICES:
        oldest = min(_services, key=lambda key: _services[key].last_used)
        item = _services.pop(oldest, None)
        if item is not None:
            await item.service.aclose()


async def get_connection_service(
    connection: LlmConnection,
    defaults: AIConfig | None = None,
) -> AIService:
    """Возвращает (и кэширует) AIService для пользовательского подключения."""
    config = connection_to_config(connection, defaults)
    key = _cache_key(config)
    now = time.monotonic()
    cached = _services.get(key)
    if cached is not None:
        cached.last_used = now
        return cached.service
    service = AIService(config)
    _services[key] = _CachedService(
        service=service,
        connection_id=connection.id,
        last_used=now,
    )
    await _evict(now)
    return service


async def invalidate_connection_services(connection_id: str) -> None:
    """Закрывает закэшированные сервисы подключения (после изменения/удаления)."""
    keys = [
        key for key, item in _services.items() if item.connection_id == connection_id
    ]
    for key in keys:
        item = _services.pop(key, None)
        if item is not None:
            await item.service.aclose()


async def close_connection_services() -> None:
    """Закрывает все пользовательские LLM-клиенты при остановке приложения."""
    items = list(_services.values())
    _services.clear()
    for item in items:
        try:
            await item.service.aclose()
        except Exception:  # pragma: no cover - defensive cleanup
            logger.exception("Не удалось закрыть клиент пользовательской модели")


async def get_active_connection(user_id: str | None, session_factory=None) -> LlmConnection | None:
    """Возвращает активное подключение пользователя или None (модель студии)."""
    if not user_id:
        return None
    factory = session_factory or AsyncSessionLocal
    try:
        async with factory() as db:
            preference = await db.get(UserLlmPreference, user_id)
            if preference is None or not preference.connection_id:
                return None
            result = await db.execute(
                select(LlmConnection).where(
                    LlmConnection.id == preference.connection_id,
                    LlmConnection.user_id == user_id,
                )
            )
            return result.scalar_one_or_none()
    except SQLAlchemyError:
        # Без доступа к БД приложение продолжает работать на модели студии,
        # как и до появления пользовательских подключений.
        logger.warning(
            "Не удалось прочитать активное LLM-подключение пользователя %s; "
            "использую модель студии",
            user_id,
            exc_info=True,
        )
        return None


async def resolve_ai_service(
    user: Any,
    default_service: AIService | None,
    session_factory=None,
) -> AIService | None:
    """Сервис активной модели пользователя либо серверный сервис по умолчанию."""
    connection = await get_active_connection(
        getattr(user, "id", None),
        session_factory,
    )
    if connection is None:
        return default_service
    defaults = getattr(default_service, "config", None)
    if not isinstance(defaults, AIConfig):
        defaults = None
    return await get_connection_service(connection, defaults)


@dataclass(frozen=True)
class ProbeResult:
    ok: bool
    latency_ms: float
    model: str | None = None
    supports_tools: bool | None = None
    error: str | None = None


def _sanitize_error(message: str, api_key: str | None) -> str:
    text = (message or "").strip() or "Неизвестная ошибка провайдера"
    if api_key and len(api_key) >= 4 and api_key != "local-dev":
        text = text.replace(api_key, "***")
    return text[:500]


def _looks_like_tools_unsupported(message: str) -> bool:
    lowered = message.lower()
    return any(
        token in lowered
        for token in ("tool", "function", "400", "422", "unsupported", "not support", "invalid")
    )


async def probe_ai_config(config: AIConfig) -> ProbeResult:
    """Проверяет подключение: доступность провайдера и поддержку tool calling."""
    service = AIService(config)
    messages = [{"role": "user", "content": "Ответь одним словом: ok"}]
    started = time.perf_counter()

    def elapsed() -> float:
        return round((time.perf_counter() - started) * 1000, 1)

    try:
        try:
            await service.complete(
                messages,
                tools=[PROBE_TOOL],
                tool_choice="auto",
                max_tokens=32,
            )
            return ProbeResult(
                ok=True,
                latency_ms=elapsed(),
                model=config.model,
                supports_tools=True,
            )
        except AIRequestError as exc:
            if not _looks_like_tools_unsupported(str(exc)):
                return ProbeResult(
                    ok=False,
                    latency_ms=elapsed(),
                    model=config.model,
                    error=_sanitize_error(str(exc), config.api_key),
                )
            try:
                await service.complete(messages, tool_choice=None, max_tokens=32)
            except AIError as inner:
                return ProbeResult(
                    ok=False,
                    latency_ms=elapsed(),
                    model=config.model,
                    error=_sanitize_error(str(inner), config.api_key),
                )
            return ProbeResult(
                ok=True,
                latency_ms=elapsed(),
                model=config.model,
                supports_tools=False,
            )
        except AIError as exc:
            return ProbeResult(
                ok=False,
                latency_ms=elapsed(),
                model=config.model,
                error=_sanitize_error(str(exc), config.api_key),
            )
    finally:
        await service.aclose()


def utcnow() -> datetime:
    return datetime.now(UTC)
