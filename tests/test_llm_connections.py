"""Пользовательские LLM-подключения: шифрование, SSRF, CRUD, резолв и агент."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from starlette.requests import Request

from api import agents
from api import llm as llm_api
from backend import main
from core.database import Base
from models.tables import LlmConnection, User, UserLlmPreference
from registry.catalog import build_registry
from services import llm_connections
from services.ai_client import (
    AIConfig,
    AICompletion,
    AIRequestError,
    AIService,
)
from services.llm_connections import (
    LLMKeyError,
    build_ai_config,
    close_connection_services,
    decrypt_api_key,
    encrypt_api_key,
    get_active_connection,
    invalidate_connection_services,
    mask_api_key,
    probe_ai_config,
    resolve_ai_service,
    validate_base_url,
)


def _sqlite_factory():
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    return engine, async_sessionmaker(engine, expire_on_commit=False)


async def _seed_user(session_factory, user_id: str = "user-llm", username: str = "llm-tester") -> User:
    async with session_factory() as db:
        user = User(
            id=user_id,
            username=username,
            display_name="LLM Tester",
            role="student",
            created_at=datetime.now(UTC),
        )
        db.add(user)
        await db.commit()
    return user


def _fake_request(model: str = "studio-model") -> SimpleNamespace:
    service = AIService(
        AIConfig(
            enabled=True,
            api_key="sk-studio",
            base_url="https://api.openai.com/v1",
            model=model,
        )
    )
    return SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(ai_service=service),
        )
    )


# --------------------------------------------------------------------------- #
# Шифрование и маскирование                                                    #
# --------------------------------------------------------------------------- #


def test_api_key_encryption_roundtrip_and_mask(monkeypatch):
    monkeypatch.setenv("LLM_SETTINGS_SECRET", "unit-test-secret")

    token = encrypt_api_key("sk-very-secret-key-1234")
    assert token and "sk-very-secret-key-1234" not in token
    assert decrypt_api_key(token) == "sk-very-secret-key-1234"
    assert decrypt_api_key(None) == ""
    assert encrypt_api_key("   ") is None

    assert mask_api_key("sk-very-secret-key-1234") == "sk-…1234"
    assert mask_api_key("short") == "••••••"
    assert mask_api_key(None) is None

    monkeypatch.setenv("LLM_SETTINGS_SECRET", "another-secret")
    with pytest.raises(LLMKeyError):
        decrypt_api_key(token)


def test_connection_config_overrides_model_but_keeps_server_policy():
    defaults = AIConfig(
        enabled=True,
        api_key="sk-studio",
        base_url="https://api.openai.com/v1",
        model="gpt-4o-mini",
        temperature=0.2,
        max_tokens=1200,
        timeout_seconds=45.0,
        max_retries=3,
        max_history_messages=12,
        system_prompt="Студийный промпт",
    )
    config = build_ai_config(
        base_url="https://openrouter.ai/api/v1",
        model="user-model",
        api_key="sk-user",
        name="Мой OpenRouter",
        temperature=None,
        max_tokens=800,
        extra_body={"thinking": {"type": "disabled"}},
        defaults=defaults,
    )

    assert config.enabled is True
    assert config.base_url == "https://openrouter.ai/api/v1"
    assert config.model == "user-model"
    assert config.api_key == "sk-user"
    assert config.connection_name == "Мой OpenRouter"
    # temperature не задан в подключении — берётся серверный дефолт
    assert config.temperature == 0.2
    assert config.max_tokens == 800
    assert config.extra_body == {"thinking": {"type": "disabled"}}
    assert config.system_prompt == "Студийный промпт"
    assert config.timeout_seconds == 45.0
    assert config.max_retries == 3
    assert config.max_history_messages == 12

    keyless_local = build_ai_config(
        base_url="http://127.0.0.1:11434/v1",
        model="llama3.1",
        api_key="",
        defaults=defaults,
    )
    assert keyless_local.api_key == "local-dev"


# --------------------------------------------------------------------------- #
# Валидация base_url / SSRF                                                    #
# --------------------------------------------------------------------------- #


def test_validate_base_url_rejects_unsafe_shapes(monkeypatch):
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false")
    for bad in (
        "",
        "ftp://example.com/v1",
        "https://user:pass@8.8.8.8/v1",
        "https://8.8.8.8/v1#frag",
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434/v1",
        "http://10.0.0.5/v1",
    ):
        with pytest.raises(ValueError):
            asyncio.run(validate_base_url(bad))


def test_validate_base_url_normalizes_public_and_allows_local_with_flag(monkeypatch):
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false")
    url, is_local = asyncio.run(validate_base_url("https://8.8.8.8/v1/"))
    assert url == "https://8.8.8.8/v1"
    assert is_local is False

    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "true")
    url, is_local = asyncio.run(validate_base_url("http://127.0.0.1:11434/v1/"))
    assert url == "http://127.0.0.1:11434/v1"
    assert is_local is True


# --------------------------------------------------------------------------- #
# Проверка подключения (probe)                                                 #
# --------------------------------------------------------------------------- #


class _ProbeFakeService:
    def __init__(self, config, responses):
        self.config = config
        self.responses = list(responses)
        self.calls: list[dict] = []
        self.closed = False

    async def complete(self, messages, **kwargs):
        self.calls.append({"messages": messages, **kwargs})
        result = self.responses.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    async def aclose(self):
        self.closed = True


@pytest.mark.parametrize(
    "responses, expected_ok, expected_tools, calls",
    [
        ([(AICompletion(content="ok", model="m"),)], True, True, 1),
        (
            [
                AIRequestError("Ошибка ИИ-провайдера: 400 tools are not supported"),
                AICompletion(content="ok", model="m"),
            ],
            True,
            False,
            2,
        ),
        (
            [AIRequestError("Ошибка ИИ-провайдера: 401 Incorrect API key sk-secret-key")],
            False,
            None,
            1,
        ),
    ],
)
def test_probe_detects_connectivity_and_tool_support(
    monkeypatch, responses, expected_ok, expected_tools, calls
):
    created: list[_ProbeFakeService] = []

    def factory(config):
        service = _ProbeFakeService(config, responses)
        created.append(service)
        return service

    monkeypatch.setattr(llm_connections, "AIService", factory)
    config = build_ai_config(
        base_url="https://8.8.8.8/v1",
        model="m",
        api_key="sk-secret-key",
    )
    result = asyncio.run(probe_ai_config(config))

    assert result.ok is expected_ok
    assert result.supports_tools is expected_tools
    assert len(created[0].calls) == calls
    assert created[0].closed is True
    if not expected_ok:
        assert result.error and "sk-secret-key" not in result.error


# --------------------------------------------------------------------------- #
# Резолв активного сервиса                                                     #
# --------------------------------------------------------------------------- #


def test_resolve_ai_service_uses_active_connection_and_caches(monkeypatch):
    monkeypatch.setenv("LLM_SETTINGS_SECRET", "unit-test-secret")

    async def scenario():
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        try:
            user = await _seed_user(session_factory)
            default = AIService(
                AIConfig(enabled=True, api_key="sk-studio", model="studio-model")
            )
            # Без предпочтения — серверный сервис.
            assert await resolve_ai_service(user, default, session_factory) is default

            async with session_factory() as db:
                connection = LlmConnection(
                    id="conn-1",
                    user_id=user.id,
                    name="Мой провайдер",
                    base_url="https://8.8.8.8/v1",
                    model="user-model",
                    api_key_encrypted=encrypt_api_key("sk-user-key"),
                    temperature=0.5,
                )
                db.add(connection)
                db.add(UserLlmPreference(user_id=user.id, connection_id="conn-1"))
                await db.commit()

            first = await resolve_ai_service(user, default, session_factory)
            assert first is not default
            assert first.config.connection_name == "Мой провайдер"
            assert first.config.model == "user-model"
            assert first.config.base_url == "https://8.8.8.8/v1"
            assert first.config.api_key == "sk-user-key"
            assert first.config.temperature == 0.5
            assert first.config.system_prompt == default.config.system_prompt

            second = await resolve_ai_service(user, default, session_factory)
            assert second is first

            await invalidate_connection_services("conn-1")
            third = await resolve_ai_service(user, default, session_factory)
            assert third is not first

            # Другой пользователь не получает чужое подключение.
            other = await _seed_user(session_factory, "user-other", "other-tester")
            assert await resolve_ai_service(other, default, session_factory) is default

            # Сброс выбора возвращает модель студии.
            async with session_factory() as db:
                pref = await db.get(UserLlmPreference, user.id)
                pref.connection_id = None
                await db.commit()
            assert await resolve_ai_service(user, default, session_factory) is default
        finally:
            await close_connection_services()
            await engine.dispose()

    asyncio.run(scenario())


def test_resolve_ai_service_propagates_unexpected_errors():
    class BrokenContext:
        async def __aenter__(self):
            raise RuntimeError("db down")

        async def __aexit__(self, *args):
            return False

    default = AIService(AIConfig(enabled=True, api_key="sk-studio", model="studio"))
    with pytest.raises(RuntimeError):
        asyncio.run(
            resolve_ai_service(
                SimpleNamespace(id="user-1"),
                default,
                lambda: BrokenContext(),
            )
        )


def test_resolve_ai_service_falls_back_to_studio_on_database_error():
    from sqlalchemy.exc import OperationalError

    class FailingContext:
        async def __aenter__(self):
            raise OperationalError("SELECT ...", {}, Exception("connection refused"))

        async def __aexit__(self, *args):
            return False

    default = AIService(AIConfig(enabled=True, api_key="sk-studio", model="studio"))
    resolved = asyncio.run(
        resolve_ai_service(
            SimpleNamespace(id="user-1"),
            default,
            lambda: FailingContext(),
        )
    )
    assert resolved is default


# --------------------------------------------------------------------------- #
# CRUD API (на sqlite-сессии, без HTTP-слоя)                                   #
# --------------------------------------------------------------------------- #


def test_connection_crud_isolated_between_users(monkeypatch):
    monkeypatch.setenv("LLM_SETTINGS_SECRET", "unit-test-secret")
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false")
    monkeypatch.setattr(llm_api, "invalidate_connection_services", _async_noop)

    async def scenario():
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        try:
            alice = await _seed_user(session_factory, "alice", "alice")
            bob = await _seed_user(session_factory, "bob", "bob")
            request = _fake_request()

            async with session_factory() as db:
                created = await llm_api.create_connection(
                    llm_api.LlmConnectionCreate(
                        name="  OpenRouter  ",
                        base_url="https://8.8.8.8/v1/",
                        model="  gpt-test  ",
                        api_key="sk-alice-secret-key",
                        max_tokens=500,
                    ),
                    alice,
                    db,
                )
            assert created.name == "OpenRouter"
            assert created.base_url == "https://8.8.8.8/v1"
            assert created.model == "gpt-test"
            assert created.has_api_key is True
            assert created.api_key_masked == "sk-…-key"
            assert created.max_tokens == 500

            connection_id = created.id

            # Ключ не хранится в открытом виде.
            async with session_factory() as db:
                stored = await db.get(LlmConnection, connection_id)
                assert stored.api_key_encrypted
                assert "sk-alice-secret-key" not in stored.api_key_encrypted

            # Список: только свои подключения и маска ключа.
            async with session_factory() as db:
                listing = await llm_api.list_connections(request, alice, db)
            assert listing.active_connection_id is None
            assert [item.id for item in listing.connections] == [connection_id]
            assert listing.studio.model == "studio-model"
            assert listing.studio.enabled is True
            dumped = listing.model_dump_json()
            assert "sk-alice-secret-key" not in dumped

            # Bob не видит и не трогает подключение Alice.
            async with session_factory() as db:
                bob_listing = await llm_api.list_connections(request, bob, db)
                assert bob_listing.connections == []
                for call in (
                    llm_api.update_connection(
                        connection_id,
                        llm_api.LlmConnectionUpdate(name="hack"),
                        bob,
                        db,
                    ),
                    llm_api.delete_connection(connection_id, bob, db),
                    llm_api.set_preference(
                        llm_api.PreferenceRequest(connection_id=connection_id),
                        bob,
                        db,
                    ),
                ):
                    with pytest.raises(HTTPException) as exc_info:
                        await call
                    assert exc_info.value.status_code == 404

            # Выбор активной модели и чтение резолвером.
            async with session_factory() as db:
                pref = await llm_api.set_preference(
                    llm_api.PreferenceRequest(connection_id=connection_id),
                    alice,
                    db,
                )
            assert pref.active_connection_id == connection_id
            active = await get_active_connection(alice.id, session_factory)
            assert active is not None and active.id == connection_id

            # Редактирование без api_key сохраняет старый ключ.
            async with session_factory() as db:
                updated = await llm_api.update_connection(
                    connection_id,
                    llm_api.LlmConnectionUpdate(
                        name="Новое имя",
                        model="gpt-2",
                        api_key="",
                        temperature=0.7,
                        extra_body={"thinking": {"type": "disabled"}},
                    ),
                    alice,
                    db,
                )
            assert updated.name == "Новое имя"
            assert updated.model == "gpt-2"
            assert updated.has_api_key is True
            assert updated.temperature == 0.7
            assert updated.extra_body == {"thinking": {"type": "disabled"}}

            # Можно сбросить temperature обратно в null.
            async with session_factory() as db:
                updated = await llm_api.update_connection(
                    connection_id,
                    llm_api.LlmConnectionUpdate(temperature=None),
                    alice,
                    db,
                )
            assert updated.temperature is None

            # Нельзя сохранить remote-подключение без ключа.
            async with session_factory() as db:
                with pytest.raises(HTTPException) as exc_info:
                    await _clear_and_require_key(llm_api, alice, db, connection_id)
                assert exc_info.value.status_code == 422

            # Удаление сбрасывает предпочтение.
            async with session_factory() as db:
                response = await llm_api.delete_connection(connection_id, alice, db)
                assert response.status_code == 204
                assert await db.get(LlmConnection, connection_id) is None
                pref_row = await db.get(UserLlmPreference, alice.id)
                assert pref_row is not None and pref_row.connection_id is None
        finally:
            await engine.dispose()

    asyncio.run(scenario())


async def _clear_and_require_key(llm_api_module, user, db, connection_id):
    # Обнуляем ключ в БД и пробуем сохранить remote-подключение без нового ключа.
    row = await db.get(LlmConnection, connection_id)
    row.api_key_encrypted = None
    await db.commit()
    return await llm_api_module.update_connection(
        connection_id,
        llm_api_module.LlmConnectionUpdate(api_key=""),
        user,
        db,
    )


async def _async_noop(*args, **kwargs):
    return None


def test_connection_create_validates_key_url_and_limit(monkeypatch):
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "true")
    monkeypatch.setattr(llm_api, "invalidate_connection_services", _async_noop)

    async def scenario():
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        try:
            user = await _seed_user(session_factory)
            async with session_factory() as db:
                # Локальный провайдер без ключа разрешён.
                local = await llm_api.create_connection(
                    llm_api.LlmConnectionCreate(
                        name="Ollama",
                        base_url="http://127.0.0.1:11434/v1",
                        model="llama3.1",
                    ),
                    user,
                    db,
                )
                assert local.has_api_key is False
                assert local.api_key_masked is None

                with pytest.raises(HTTPException) as exc_info:
                    await llm_api.create_connection(
                        llm_api.LlmConnectionCreate(
                            name="Bad",
                            base_url="ftp://127.0.0.1/v1",
                            model="m",
                        ),
                        user,
                        db,
                    )
                assert exc_info.value.status_code == 422

                monkeypatch.setattr(llm_api, "MAX_CONNECTIONS_PER_USER", 1)
                with pytest.raises(HTTPException) as exc_info:
                    await llm_api.create_connection(
                        llm_api.LlmConnectionCreate(
                            name="Second",
                            base_url="http://127.0.0.1:11434/v1",
                            model="m",
                        ),
                        user,
                        db,
                    )
                assert exc_info.value.status_code == 409
        finally:
            await engine.dispose()

    asyncio.run(scenario())


def test_test_connection_endpoint_validates_without_network(monkeypatch):
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false")
    monkeypatch.setattr(llm_api, "enforce_ai_rate_limit", lambda user: None)

    request = _fake_request()
    user = SimpleNamespace(id="user-test")

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            llm_api.test_connection(
                llm_api.LlmConnectionTestRequest(
                    base_url="http://127.0.0.1:11434/v1",
                    model="llama3.1",
                ),
                request,
                user,
            )
        )
    assert exc_info.value.status_code == 422

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            llm_api.test_connection(
                llm_api.LlmConnectionTestRequest(
                    base_url="https://8.8.8.8/v1",
                    model="m",
                ),
                request,
                user,
            )
        )
    assert exc_info.value.status_code == 422


def test_test_connection_endpoint_returns_probe_result(monkeypatch):
    monkeypatch.setattr(llm_api, "enforce_ai_rate_limit", lambda user: None)

    captured: dict = {}

    async def fake_probe(config):
        captured["model"] = config.model
        captured["base_url"] = config.base_url
        captured["api_key"] = config.api_key
        captured["timeout"] = config.timeout_seconds
        captured["retries"] = config.max_retries
        return llm_connections.ProbeResult(
            ok=True,
            latency_ms=12.5,
            model=config.model,
            supports_tools=True,
        )

    monkeypatch.setattr(llm_api, "probe_ai_config", fake_probe)

    response = asyncio.run(
        llm_api.test_connection(
            llm_api.LlmConnectionTestRequest(
                base_url="https://8.8.8.8/v1",
                model="m",
                api_key="sk-key",
            ),
            _fake_request(),
            SimpleNamespace(id="user-test"),
        )
    )
    assert response.ok is True
    assert response.supports_tools is True
    assert captured["model"] == "m"
    assert captured["api_key"] == "sk-key"
    assert captured["retries"] == 0
    assert captured["timeout"] <= 20.0


# --------------------------------------------------------------------------- #
# Чат и ИИ-агент                                                               #
# --------------------------------------------------------------------------- #


def test_chat_answer_reports_user_model_failure_instead_of_silent_fallback():
    class FailingUserService:
        enabled = True

        class config:
            connection_name = "Мой провайдер"
            system_prompt = "test"
            max_history_messages = 10

        async def complete(self, *args, **kwargs):
            raise AIRequestError("ИИ-провайдер недоступен")

    answer = asyncio.run(
        main.general_chat_answer(
            FailingUserService(),
            "привет",
            [],
        )
    )
    assert "Мой провайдер" in answer
    assert "Модель студии" in answer

    class FailingStudioService(FailingUserService):
        class config:
            connection_name = None
            system_prompt = "test"
            max_history_messages = 10

    studio_answer = asyncio.run(
        main.general_chat_answer(FailingStudioService(), "привет", [])
    )
    assert studio_answer == main.CHAT_FALLBACK


def test_chat_route_uses_resolved_user_service(monkeypatch):
    """route_chat_message должен отвечать через сервис, выбранный пользователем."""
    from router.neural import RouteOutcome

    class ChatRoute:
        def route(self, query, has_dataset=False):
            return RouteOutcome(
                model_version="test-router",
                status="chat",
                app_id=None,
                candidates=[],
                confidence=0.3,
                scores={"unknown": 0.7},
                reason="no_intent_evidence",
            )

    class RecordingService:
        enabled = True

        class config:
            connection_name = "Мой провайдер"
            system_prompt = "test"
            max_history_messages = 10

        def __init__(self):
            self.calls = 0

        async def complete(self, messages, tool_choice=None):
            self.calls += 1
            return AICompletion(content="Ответ своей модели.", model="user-model")

    async def scenario():
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        original_main = main.AsyncSessionLocal
        monkeypatch.setattr(main, "AsyncSessionLocal", session_factory)

        async def fake_resolve(user, default_service, session_factory_arg=None):
            return custom

        custom = RecordingService()
        default = RecordingService()
        monkeypatch.setattr(main, "resolve_ai_service", fake_resolve)
        try:
            user = await _seed_user(session_factory)
            response = await main.route_chat_message(
                main.ChatRouteRequest(query="Привет! Расскажи анекдот."),
                ChatRoute(),
                user,
                default,
            )
            assert response["answer"] == "Ответ своей модели."
            assert custom.calls == 1
            assert default.calls == 0
        finally:
            monkeypatch.setattr(main, "AsyncSessionLocal", original_main)
            await engine.dispose()

    asyncio.run(scenario())


def _collaborate_request(mini_app: FastAPI) -> Request:
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/agents/collaborate",
        "query_string": b"",
        "headers": [],
        "app": mini_app,
    }
    return Request(scope)


class _DisabledHub:
    enabled = False

    def resolve(self, agent_id=None):  # pragma: no cover - guard
        raise AssertionError("глобальный hub не должен использоваться")


def _mini_app() -> FastAPI:
    mini_app = FastAPI()

    @mini_app.get("/api/research-board/sessions/{session_id}")
    async def state(session_id: str):
        return {
            "state": {
                "state_version": 2,
                "conversation_id": "conv-1",
                "payload": {"claims": []},
            }
        }

    @mini_app.post("/api/research-board/sessions/{session_id}/actions")
    async def action(session_id: str):
        return {"state": {"state_version": 3, "payload": {"claims": []}}}

    return mini_app


def test_agent_uses_user_model_even_when_global_collaboration_disabled(monkeypatch):
    connection = SimpleNamespace(
        id="conn-1",
        name="Мой провайдер",
        base_url="https://8.8.8.8/v1",
        model="user-model",
    )

    class FakeUserAIService:
        config = AIConfig(enabled=True, api_key="sk-user", model="user-model")

        def __init__(self):
            self.calls = []

        async def complete(self, messages, **kwargs):
            self.calls.append(kwargs)
            return AICompletion(
                content="Добавляю утверждение",
                model="user-model",
                tool_calls=[],
            )

    fake_service = FakeUserAIService()

    async def fake_active(user_id, session_factory=None):
        assert user_id == "user-1"
        return connection

    async def fake_service_factory(conn, defaults=None):
        assert conn is connection
        return fake_service

    monkeypatch.setattr(agents, "get_active_connection", fake_active)
    monkeypatch.setattr(agents, "get_connection_service", fake_service_factory)
    monkeypatch.setattr(agents, "enforce_ai_rate_limit", lambda user: None)

    response = asyncio.run(
        agents.collaborate_with_agent(
            agents.CollaborateRequest(
                app_id="research-board",
                session_id="session-1",
                expected_version=2,
                user_instruction="добавь утверждение",
            ),
            _collaborate_request(_mini_app()),
            build_registry(),
            SimpleNamespace(id="user-1"),
            _DisabledHub(),
        )
    )

    assert response.status == "completed"
    assert response.agent_id == "user-model"
    assert response.reply_text == "Добавляю утверждение"
    assert fake_service.calls and fake_service.calls[0]["tools"]
    assert fake_service.calls[0]["tool_choice"] == "auto"


def test_agent_reports_user_model_tool_failure(monkeypatch):
    connection = SimpleNamespace(
        id="conn-1",
        name="Мой провайдер",
        base_url="https://8.8.8.8/v1",
        model="user-model",
    )

    class FailingAIService:
        config = AIConfig(enabled=True, api_key="sk-user", model="user-model")

        async def complete(self, messages, **kwargs):
            raise AIRequestError("Ошибка ИИ-провайдера: 400 tools are not supported")

    async def fake_active(user_id, session_factory=None):
        return connection

    async def fake_service_factory(conn, defaults=None):
        return FailingAIService()

    monkeypatch.setattr(agents, "get_active_connection", fake_active)
    monkeypatch.setattr(agents, "get_connection_service", fake_service_factory)
    monkeypatch.setattr(agents, "enforce_ai_rate_limit", lambda user: None)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            agents.collaborate_with_agent(
                agents.CollaborateRequest(
                    app_id="research-board",
                    session_id="session-1",
                    expected_version=2,
                    user_instruction="добавь утверждение",
                ),
                _collaborate_request(_mini_app()),
                build_registry(),
                SimpleNamespace(id="user-1"),
                _DisabledHub(),
            )
        )
    assert exc_info.value.status_code == 502
    assert "Мой провайдер" in exc_info.value.detail
    assert "tool calling" in exc_info.value.detail


def test_agent_without_user_model_keeps_disabled_behaviour(monkeypatch):
    async def no_connection(user_id, session_factory=None):
        return None

    monkeypatch.setattr(agents, "get_active_connection", no_connection)

    response = asyncio.run(
        agents.collaborate_with_agent(
            agents.CollaborateRequest(
                app_id="research-board",
                session_id="session-1",
                expected_version=2,
                user_instruction="добавь утверждение",
            ),
            _collaborate_request(_mini_app()),
            build_registry(),
            SimpleNamespace(id="user-1"),
            _DisabledHub(),
        )
    )
    assert response.status == "disabled"
    assert response.agent_id == "none"


def test_llm_endpoints_are_registered_in_app():
    paths = set(main.app.openapi()["paths"])
    assert "/api/v1/llm/connections" in paths
    assert "/api/v1/llm/connections/{connection_id}" in paths
    assert "/api/v1/llm/connections/test" in paths
    assert "/api/v1/llm/preferences" in paths


def test_llm_http_flow_with_sqlite(monkeypatch):
    """HTTP-контракт: CRUD, выбор модели и проверка подключения."""
    import httpx
    from fastapi import FastAPI

    from core.database import get_db
    from core.security import get_current_user

    monkeypatch.setenv("LLM_SETTINGS_SECRET", "unit-test-secret")
    monkeypatch.setenv("ALLOW_PRIVATE_LLM_ENDPOINTS", "false")
    monkeypatch.setattr(llm_api, "invalidate_connection_services", _async_noop)

    async def fake_probe(config):
        return llm_connections.ProbeResult(
            ok=True,
            latency_ms=5.0,
            model=config.model,
            supports_tools=True,
        )

    monkeypatch.setattr(llm_api, "probe_ai_config", fake_probe)

    async def scenario():
        engine, session_factory = _sqlite_factory()
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        try:
            user = await _seed_user(session_factory)
            monkeypatch.setattr(llm_api, "AsyncSessionLocal", session_factory)

            app = FastAPI()
            app.include_router(llm_api.router)
            app.state.ai_service = AIService(
                AIConfig(enabled=True, api_key="sk-studio", model="studio-model")
            )

            async def override_db():
                async with session_factory() as session:
                    yield session

            app.dependency_overrides[get_db] = override_db
            app.dependency_overrides[get_current_user] = lambda: user

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                # Нет подключений — доступна модель студии.
                listing = await client.get("/api/v1/llm/connections")
                assert listing.status_code == 200
                assert listing.json()["studio"]["model"] == "studio-model"
                assert listing.json()["active_connection_id"] is None

                created = await client.post(
                    "/api/v1/llm/connections",
                    json={
                        "name": "OpenRouter",
                        "base_url": "https://8.8.8.8/v1",
                        "model": "gpt-test",
                        "api_key": "sk-http-secret-key",
                    },
                )
                assert created.status_code == 201, created.text
                body = created.json()
                assert body["api_key_masked"] == "sk-…-key"
                assert "sk-http-secret-key" not in created.text
                connection_id = body["id"]

                patched = await client.patch(
                    f"/api/v1/llm/connections/{connection_id}",
                    json={"name": "OpenRouter 2"},
                )
                assert patched.status_code == 200
                assert patched.json()["name"] == "OpenRouter 2"
                assert patched.json()["has_api_key"] is True

                selected = await client.put(
                    "/api/v1/llm/preferences",
                    json={"connection_id": connection_id},
                )
                assert selected.status_code == 200
                assert selected.json()["active_connection_id"] == connection_id

                listing = await client.get("/api/v1/llm/connections")
                assert listing.json()["active_connection_id"] == connection_id
                assert listing.json()["connections"][0]["is_active"] is True

                tested = await client.post(
                    "/api/v1/llm/connections/test",
                    json={"connection_id": connection_id},
                )
                assert tested.status_code == 200, tested.text
                assert tested.json()["ok"] is True
                assert tested.json()["supports_tools"] is True

                reset = await client.put(
                    "/api/v1/llm/preferences",
                    json={"connection_id": None},
                )
                assert reset.json()["active_connection_id"] is None

                deleted = await client.delete(
                    f"/api/v1/llm/connections/{connection_id}"
                )
                assert deleted.status_code == 204
                assert (await client.get("/api/v1/llm/connections")).json()["connections"] == []
        finally:
            await close_connection_services()
            await engine.dispose()

    asyncio.run(scenario())
