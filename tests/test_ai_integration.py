from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

from services.agent_hub import (
    AgentSessionContext,
    OpenAICompatibleAgent,
    OpenAISDKAgent,
    _env_positive_float,
    manifest_to_openai_tools,
)
from services.ai_client import (
    AIConfig,
    AICompletion,
    AINotConfiguredError,
    AIService,
    ToolCall,
)


class FakeCompletions:
    def __init__(self, response):
        self.response = response
        self.payload = None

    async def create(self, **payload):
        self.payload = payload
        return self.response


class FakeClient:
    def __init__(self, response):
        self.chat = SimpleNamespace(completions=FakeCompletions(response))
        self.closed = False

    async def close(self):
        self.closed = True


def completion_response(
    *,
    content: str = "готово",
    tool_name: str | None = None,
    tool_arguments: str = "{}",
    invalid_json: bool = False,
):
    tool_calls = []
    if tool_name is not None:
        tool_calls.append(
            SimpleNamespace(
                id="call-1",
                function=SimpleNamespace(name=tool_name, arguments=tool_arguments),
            )
        )
    message = SimpleNamespace(content=content, tool_calls=tool_calls)
    choice = SimpleNamespace(message=message, finish_reason="tool_calls" if tool_calls else "stop")
    usage = SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15)
    return SimpleNamespace(choices=[choice], model="fake-model", usage=usage)


def manifest() -> dict:
    return {
        "app_id": "research-board",
        "title": "Research Board",
        "description": "Доска утверждений",
        "allowed_actions": [
            {
                "action": "add_claim",
                "description": "Добавить утверждение",
                "requires_confirmation": False,
                "input_schema": {
                    "type": "object",
                    "required": ["action", "claim"],
                    "properties": {
                        "action": {"const": "add_claim"},
                        "claim": {"type": "object"},
                    },
                },
            },
            {
                "action": "delete_claim",
                "description": "Удалить утверждение",
                "requires_confirmation": True,
                "input_schema": {
                    "type": "object",
                    "required": ["action", "claim_id"],
                    "properties": {
                        "action": {"const": "delete_claim"},
                        "claim_id": {"type": "string"},
                    },
                },
            },
        ],
    }


def context() -> AgentSessionContext:
    return AgentSessionContext(
        session_id="session-1",
        conversation_id="conversation-1",
        app_id="research-board",
        state_version=2,
        user_instruction="Добавь утверждение",
        current_state={"claims": []},
        manifest=manifest(),
    )


def test_config_from_env_requires_key_for_official_endpoint_and_allows_local():
    official = AIConfig.from_env({"AI_ENABLED": "true", "OPENAI_BASE_URL": "https://api.openai.com/v1"})
    assert official.enabled is False

    local = AIConfig.from_env({"AI_ENABLED": "true", "OPENAI_BASE_URL": "http://127.0.0.1:11434/v1"})
    assert local.enabled is True
    assert local.api_key == "local-dev"

    disabled = AIConfig.from_env(
        {"AI_ENABLED": "false", "OPENAI_API_KEY": "sk-test", "OPENAI_BASE_URL": "https://api.openai.com/v1"}
    )
    assert disabled.enabled is False


def test_agent_api_timeout_is_read_from_env_and_falls_back(monkeypatch):
    monkeypatch.delenv("AGENT_API_TIMEOUT_SECONDS", raising=False)
    assert _env_positive_float("AGENT_API_TIMEOUT_SECONDS", 60.0) == 60.0

    monkeypatch.setenv("AGENT_API_TIMEOUT_SECONDS", "45.5")
    assert _env_positive_float("AGENT_API_TIMEOUT_SECONDS", 60.0) == 45.5

    for broken in ("", "abc", "0", "-5"):
        monkeypatch.setenv("AGENT_API_TIMEOUT_SECONDS", broken)
        assert _env_positive_float("AGENT_API_TIMEOUT_SECONDS", 60.0) == 60.0


def test_config_parses_extra_body():
    config = AIConfig.from_env(
        {
            "AI_ENABLED": "true",
            "OPENAI_API_KEY": "sk-test",
            "AI_EXTRA_BODY": '{"thinking": {"type": "disabled"}}',
        }
    )
    assert config.extra_body == {"thinking": {"type": "disabled"}}

    invalid = AIConfig.from_env({"AI_EXTRA_BODY": "не json"})
    assert invalid.extra_body is None

    not_object = AIConfig.from_env({"AI_EXTRA_BODY": "[1, 2, 3]"})
    assert not_object.extra_body is None


def test_service_parses_content_tool_calls_and_usage():
    client = FakeClient(
        completion_response(
            content="Добавляю утверждение",
            tool_name="add_claim",
            tool_arguments=json.dumps({"action": "add_claim", "claim": {"id": "c1"}}),
        )
    )
    service = AIService(
        AIConfig(enabled=True, api_key="sk-test", model="test-model"),
        client=client,
    )

    completion = asyncio.run(
        service.complete(
            [{"role": "user", "content": "привет"}],
            tools=manifest_to_openai_tools(manifest()),
        )
    )

    assert completion.content == "Добавляю утверждение"
    assert completion.model == "fake-model"
    assert completion.usage == {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
    assert completion.tool_calls[0].name == "add_claim"
    assert completion.tool_calls[0].arguments["claim"]["id"] == "c1"
    assert client.chat.completions.payload["model"] == "test-model"
    assert client.chat.completions.payload["tool_choice"] == "auto"


def test_service_passes_extra_body_to_sdk():
    client = FakeClient(completion_response())
    service = AIService(
        AIConfig(
            enabled=True,
            api_key="sk-test",
            extra_body={"thinking": {"type": "disabled"}},
        ),
        client=client,
    )

    asyncio.run(service.complete([{"role": "user", "content": "x"}]))

    assert client.chat.completions.payload["extra_body"] == {
        "thinking": {"type": "disabled"}
    }


def test_service_does_not_crash_on_invalid_tool_json():
    client = FakeClient(
        completion_response(tool_name="add_claim", tool_arguments="{not json")
    )
    service = AIService(AIConfig(enabled=True, api_key="sk-test"), client=client)

    completion = asyncio.run(service.complete([{"role": "user", "content": "x"}]))

    assert completion.tool_calls[0].parse_error
    assert completion.tool_calls[0].arguments == {}


def test_service_without_key_raises_clear_error():
    service = AIService(AIConfig(enabled=False, api_key=None), client=None)
    with pytest.raises(AINotConfiguredError):
        asyncio.run(service.complete([{"role": "user", "content": "x"}]))


def test_manifest_tools_convert_const_to_enum_and_mark_confirmation():
    tools = manifest_to_openai_tools(manifest())
    add_claim, delete_claim = tools

    assert add_claim["function"]["parameters"]["properties"]["action"]["enum"] == ["add_claim"]
    assert "const" not in add_claim["function"]["parameters"]["properties"]["action"]
    assert "требует подтверждения" in delete_claim["function"]["description"]


class FakeAIService:
    def __init__(self, completion: AICompletion):
        self.completion = completion
        self.calls = []

    async def complete(self, messages, **kwargs):
        self.calls.append({"messages": messages, **kwargs})
        return self.completion


def test_openai_sdk_agent_builds_proposals_and_filters_unknown_tools():
    fake_ai = FakeAIService(
        AICompletion(
            content="Готово",
            model="fake",
            tool_calls=[
                ToolCall(
                    id="1",
                    name="add_claim",
                    arguments={"claim": {"id": "c1", "text": "Тезис"}},
                ),
                ToolCall(id="2", name="drop_database", arguments={}),
            ],
        )
    )
    agent = OpenAISDKAgent(fake_ai)

    result = asyncio.run(agent.collaborate(context()))

    assert result.agent_id == "openai-sdk"
    assert len(result.proposals) == 1
    assert result.proposals[0].operation == {
        "claim": {"id": "c1", "text": "Тезис"},
        "action": "add_claim",
    }
    assert any("не разрешён" in warning for warning in result.warnings)
    assert fake_ai.calls[0]["tool_choice"] == "auto"


def test_httpx_compatible_agent_uses_mock_transport():
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["payload"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "model": "remote",
                "choices": [
                    {
                        "message": {
                            "content": "Удаляю",
                            "tool_calls": [
                                {
                                    "id": "call-9",
                                    "type": "function",
                                    "function": {
                                        "name": "delete_claim",
                                        "arguments": json.dumps({"claim_id": "c1"}),
                                    },
                                }
                            ],
                        },
                        "finish_reason": "tool_calls",
                    }
                ],
            },
        )

    transport = httpx.MockTransport(handler)
    http_client = httpx.AsyncClient(transport=transport)
    agent = OpenAICompatibleAgent(
        agent_id="compatible",
        base_url="https://example.test/v1",
        api_key="secret",
        model="remote-model",
        http_client=http_client,
        extra_body={"thinking": {"type": "disabled"}},
    )

    result = asyncio.run(agent.collaborate(context()))
    asyncio.run(http_client.aclose())

    assert captured["url"] == "https://example.test/v1/chat/completions"
    assert captured["payload"]["model"] == "remote-model"
    assert captured["payload"]["thinking"] == {"type": "disabled"}
    assert result.proposals[0].operation == {"claim_id": "c1", "action": "delete_claim"}


def test_service_uses_openai_sdk_over_mock_httpx_transport():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/chat/completions")
        payload = json.loads(request.content)
        assert payload["model"] == "sdk-model"
        assert payload["messages"][0]["content"] == "привет"
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-1",
                "object": "chat.completion",
                "created": 0,
                "model": "sdk-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": "Ответ SDK",
                            "tool_calls": [
                                {
                                    "id": "call-1",
                                    "type": "function",
                                    "function": {
                                        "name": "add_claim",
                                        "arguments": json.dumps({"claim": {"id": "c1"}}),
                                    },
                                }
                            ],
                        },
                        "finish_reason": "tool_calls",
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3},
            },
        )

    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = AIService(
        AIConfig(
            enabled=True,
            api_key="sk-test",
            base_url="https://api.openai.com/v1",
            model="sdk-model",
        ),
        http_client=http_client,
    )

    async def scenario():
        try:
            return await service.complete([{"role": "user", "content": "привет"}])
        finally:
            await service.aclose()

    completion = asyncio.run(scenario())

    assert completion.content == "Ответ SDK"
    assert completion.model == "sdk-model"
    assert completion.tool_calls[0].name == "add_claim"
    assert completion.tool_calls[0].arguments["claim"]["id"] == "c1"
    assert completion.usage == {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}


class FakeStream:
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    def __aiter__(self):
        self._iterator = iter(self.chunks)
        return self

    async def __anext__(self):
        try:
            return next(self._iterator)
        except StopIteration:
            raise StopAsyncIteration

    async def aclose(self):
        self.closed = True


def stream_chunk(content: str | None = None, finish_reason: str | None = None):
    return SimpleNamespace(
        choices=[
            SimpleNamespace(
                delta=SimpleNamespace(content=content),
                finish_reason=finish_reason,
            )
        ],
        usage=None,
    )


def test_service_streams_deltas_and_closes_stream():
    stream = FakeStream(
        [
            stream_chunk("При"),
            stream_chunk("вет"),
            stream_chunk(finish_reason="stop"),
        ]
    )
    client = FakeClient(stream)
    service = AIService(AIConfig(enabled=True, api_key="sk-test"), client=client)

    async def collect():
        return [event async for event in service.stream([{"role": "user", "content": "x"}])]

    events = asyncio.run(collect())

    assert "".join(event.content for event in events if event.type == "delta") == "Привет"
    assert events[-1].type == "done"
    assert events[-1].finish_reason == "stop"
    assert stream.closed is True


def test_explorer_operations_map_to_configuration_and_critical_actions():
    from api.agents import _explorer_configuration

    current = {
        "filters": [{"column": "city", "operator": "eq", "value": "Москва"}],
        "group_by": None,
        "what_if": None,
    }

    configuration = _explorer_configuration(
        {"action": "set_filter", "column": "age", "operator": "gte", "value": 18},
        current,
    )
    assert configuration["filters"][-1] == {
        "column": "age",
        "operator": "gte",
        "value": 18,
    }
    assert len(configuration["filters"]) == 2

    grouped = _explorer_configuration(
        {"action": "set_group_by", "group_column": "city", "metric_column": "amount", "agg": "sum"},
        configuration,
    )
    assert grouped["group_by"] == "city"

    what_if = _explorer_configuration(
        {"action": "set_what_if", "parameter": "amount", "multiplier": 1.1},
        grouped,
    )
    assert what_if["what_if"] == {"column": "amount", "operation": "multiply", "value": 1.1}

    with pytest.raises(ValueError, match="не поддерживается"):
        _explorer_configuration(
            {"action": "set_filter", "column": "age", "operator": "neq", "value": 18},
            current,
        )

    with pytest.raises(ValueError, match="не поддерживается"):
        _explorer_configuration({"action": "add_chart"}, current)


def test_send_operation_uses_put_for_explorer_configuration_and_post_for_actions():

    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(
            {
                "method": request.method,
                "url": str(request.url),
                "payload": json.loads(request.content),
            }
        )
        return httpx.Response(200, json={"state": {"state_version": 4}})

    async def scenario():
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport, base_url="http://app") as client:
            await _send_operation(
                client,
                app_id="data-explorer",
                base_api_path="/api/data-explorer/sessions",
                session_id="s1",
                expected_version=3,
                operation={"action": "set_filter", "column": "city", "operator": "eq", "value": "Москва"},
                current_state={"configuration": {"filters": [], "group_by": None, "what_if": None}},
            )
            await _send_operation(
                client,
                app_id="data-explorer",
                base_api_path="/api/data-explorer/sessions",
                session_id="s1",
                expected_version=4,
                operation={"action": "export"},
                current_state={},
            )

    from api.agents import _send_operation

    asyncio.run(scenario())
    assert captured[0]["method"] == "PUT"
    assert captured[0]["url"].endswith("/api/data-explorer/sessions/s1")
    assert captured[0]["payload"]["configuration"]["filters"][0]["column"] == "city"
    assert captured[1]["method"] == "POST"
    assert captured[1]["url"].endswith("/api/data-explorer/sessions/s1/actions")
    assert captured[1]["payload"] == {"expected_version": 4, "action": "export"}
