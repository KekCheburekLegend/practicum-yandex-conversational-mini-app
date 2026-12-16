from __future__ import annotations

import copy
import json
import logging
import os
from abc import ABC, abstractmethod
from typing import Any

import httpx
from pydantic import BaseModel, Field

from services.ai_client import AIConfig, AIService, ToolCall

logger = logging.getLogger(__name__)


class AgentResponseError(RuntimeError):
    """Внешний агент вернул ответ в неожиданном формате."""


class AgentSessionContext(BaseModel):
    session_id: str
    # Research Board и Project Planner не отдают conversation_id в envelope,
    # поэтому поле опционально и при необходимости восстанавливается из AppSession.
    conversation_id: str | None = None
    app_id: str
    state_version: int
    user_instruction: str
    current_state: dict[str, Any]
    manifest: dict[str, Any]


class ProposedOperation(BaseModel):
    operation: dict[str, Any]
    rationale: str = Field(default="", max_length=300)


class AgentStepResult(BaseModel):
    agent_id: str
    reply_text: str
    proposals: list[ProposedOperation] = Field(default_factory=list)
    handoff_to_app: str | None = None
    warnings: list[str] = Field(default_factory=list)


def _parse_extra_body(raw: str | None, source: str) -> dict[str, Any] | None:
    """Разбирает JSON-объект с дополнительными полями запроса провайдера."""
    if not raw or not raw.strip():
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        logger.warning("Некорректный JSON в %s: %s", source, exc)
        return None
    if not isinstance(value, dict):
        logger.warning("%s должен быть JSON-объектом", source)
        return None
    return value


def _env_positive_float(name: str, default: float) -> float:
    """Читает положительный float из окружения, не падая на мусоре."""
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        logger.warning("Некорректное значение %s=%r, использую %s", name, raw, default)
        return default
    if value <= 0:
        logger.warning("Некорректное значение %s=%r, использую %s", name, raw, default)
        return default
    return value


def _sanitize_json_schema(value: Any) -> Any:
    """Приводит JSON Schema манифеста к подмножеству, которое понимает OpenAI.

    В манифестах действие задаётся через ``const``. Часть провайдеров и версий
    OpenAI API не принимают ``const`` в function parameters, поэтому заменяем
    его на эквивалентный ``enum`` из одного значения.
    """
    if isinstance(value, dict):
        result = {key: _sanitize_json_schema(child) for key, child in value.items() if key != "const"}
        if "const" in value:
            result["enum"] = [value["const"]]
        return result
    if isinstance(value, list):
        return [_sanitize_json_schema(item) for item in value]
    return value


def manifest_to_openai_tools(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    """Строит OpenAI tools из манифеста приложения.

    Поддерживаются оба формата ``allowed_actions``:

    * богатый (список объектов с ``action``/``input_schema``), как в JSON-манифестах;
    * компактный (список строк), как в Registry mini-app.  В этом случае
      используется общая схема с обязательным полем ``action``.
    """

    tools: list[dict[str, Any]] = []
    app_id = manifest["app_id"]
    critical_actions = set(manifest.get("critical_actions") or [])

    for raw_item in manifest.get("allowed_actions", []):
        item = {"action": raw_item} if isinstance(raw_item, str) else raw_item
        action_name = item["action"]
        requires_confirmation = bool(
            item.get("requires_confirmation", action_name in critical_actions)
        )
        description = item.get(
            "description", f"Выполнить действие '{action_name}' в {app_id}"
        )
        if requires_confirmation:
            description += " [ВНИМАНИЕ: требует подтверждения пользователя]"

        parameters = copy.deepcopy(
            item.get(
                "input_schema",
                {
                    "type": "object",
                    "required": ["action"],
                    "properties": {
                        "action": {"type": "string", "enum": [action_name]}
                    },
                    "additionalProperties": True,
                },
            )
        )
        parameters = _sanitize_json_schema(parameters)

        tools.append(
            {
                "type": "function",
                "function": {
                    "name": action_name,
                    "description": description,
                    "parameters": parameters,
                },
            }
        )

    return tools


def _build_agent_messages(ctx: AgentSessionContext) -> list[dict[str, str]]:
    system_prompt = (
        f"Ты ИИ-соавтор в мини-приложении '{ctx.app_id}' "
        f"({ctx.manifest.get('title', '')}).\n"
        f"Описание: {ctx.manifest.get('description', '')}\n"
        "Проанализируй текущее состояние сессии и инструкцию пользователя. "
        "Вызывай только инструменты, переданные в tools. Строго следуй JSON Schema "
        "аргументов и не добавляй поля, которых нет в схеме. Для критических операций "
        "(удаление, массовое изменение, экспорт) инструмент сам запросит подтверждение. "
        "Дай краткий комментарий на русском языке и не придумывай данные, "
        "которых нет в состоянии.\n"
        "ВАЖНО: перед добавлением новых сущностей (задач, зависимостей, связей) "
        "проверь, что их id ещё не заняты в current_state. Если id занят — "
        "используй следующий свободный (например, d3, d4, ...). Не переиспользуй "
        "существующие id."
    )
    user_prompt = (
        f"Инструкция пользователя: {ctx.user_instruction}\n"
        f"Текущее состояние (state_version={ctx.state_version}):\n"
        f"{json.dumps(ctx.current_state, ensure_ascii=False)}"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def _proposals_from_tool_calls(
        tool_calls: list[ToolCall],
        *,
        agent_id: str,
        allowed_actions: set[str],
) -> tuple[list[ProposedOperation], list[str]]:
    proposals: list[ProposedOperation] = []
    warnings: list[str] = []

    for call in tool_calls:
        if call.parse_error:
            warnings.append(f"Инструмент '{call.name}': {call.parse_error}")
            continue
        if call.name not in allowed_actions:
            warnings.append(f"Инструмент '{call.name}' не разрешён манифестом.")
            continue

        arguments = dict(call.arguments)
        # Имя инструмента — доверенный источник действия; аргумент action
        # от модели может быть подменён, поэтому всегда перезаписываем его.
        arguments["action"] = call.name
        proposals.append(
            ProposedOperation(
                operation=arguments,
                rationale=f"Предложено агентом {agent_id}",
            )
        )

    return proposals, warnings


def _raw_tool_call_to_tool_call(raw_call: Any) -> ToolCall | None:
    if not isinstance(raw_call, dict):
        return None
    function = raw_call.get("function") or {}
    name = function.get("name")
    if not name:
        return None

    raw_arguments = function.get("arguments", "{}")
    arguments: dict[str, Any] = {}
    parse_error: str | None = None
    if isinstance(raw_arguments, dict):
        arguments = dict(raw_arguments)
        raw_arguments = json.dumps(raw_arguments, ensure_ascii=False)
    elif isinstance(raw_arguments, str):
        if raw_arguments.strip():
            try:
                parsed = json.loads(raw_arguments)
            except json.JSONDecodeError as exc:
                parse_error = f"некорректный JSON аргументов: {exc}"
            else:
                if isinstance(parsed, dict):
                    arguments = parsed
                else:
                    parse_error = "аргументы инструмента должны быть JSON-объектом"
        else:
            raw_arguments = "{}"
    else:
        parse_error = "аргументы инструмента должны быть строкой JSON"
        raw_arguments = str(raw_arguments)

    return ToolCall(
        id=raw_call.get("id"),
        name=str(name),
        arguments=arguments,
        raw_arguments=raw_arguments if isinstance(raw_arguments, str) else "",
        parse_error=parse_error,
    )


class BaseCollaborativeAgent(ABC):
    agent_id: str
    supported_apps: list[str]

    @abstractmethod
    async def collaborate(self, ctx: AgentSessionContext) -> AgentStepResult:
        ...


class NoOpAgent(BaseCollaborativeAgent):
    agent_id = "none"
    supported_apps = ["*"]

    async def collaborate(self, ctx: AgentSessionContext) -> AgentStepResult:
        return AgentStepResult(
            agent_id="none",
            reply_text="ИИ-агент не подключён. Работайте с приложением вручную или подключите агента.",
            proposals=[],
        )


class OpenAISDKAgent(BaseCollaborativeAgent):
    """Агент на официальном OpenAI SDK с function/tool calling."""

    def __init__(
            self,
            ai_service: AIService,
            agent_id: str = "openai-sdk",
            supported_apps: list[str] | None = None,
    ):
        self.ai_service = ai_service
        self.agent_id = agent_id
        self.supported_apps = supported_apps or ["*"]

    async def collaborate(self, ctx: AgentSessionContext) -> AgentStepResult:
        tools = manifest_to_openai_tools(ctx.manifest)
        allowed_actions = {tool["function"]["name"] for tool in tools}

        completion = await self.ai_service.complete(
            _build_agent_messages(ctx),
            tools=tools or None,
            tool_choice="auto" if tools else None,
            temperature=0.1,
        )
        proposals, warnings = _proposals_from_tool_calls(
            completion.tool_calls,
            agent_id=self.agent_id,
            allowed_actions=allowed_actions,
        )

        return AgentStepResult(
            agent_id=self.agent_id,
            reply_text=completion.content or "Предлагаю следующие изменения:",
            proposals=proposals,
            warnings=warnings,
        )


class OpenAICompatibleAgent(BaseCollaborativeAgent):
    """Агент для любого OpenAI-совместимого HTTP API через httpx.

    Полезен для YandexGPT, Ollama, vLLM, OpenRouter и других провайдеров,
    которые не гарантируют совместимость с официальным OpenAI SDK.
    """

    def __init__(
            self,
            agent_id: str,
            base_url: str,
            api_key: str,
            model: str,
            supported_apps: list[str] | None = None,
            *,
            http_client: httpx.AsyncClient | None = None,
            timeout: float = 30.0,
            extra_body: dict[str, Any] | None = None,
    ):
        if not base_url.strip():
            raise ValueError("base_url обязателен для OpenAICompatibleAgent")
        self.agent_id = agent_id
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.supported_apps = supported_apps or ["*"]
        self.http_client = http_client
        self.timeout = timeout
        self.extra_body = extra_body or {}

    @property
    def chat_completions_url(self) -> str:
        if self.base_url.endswith("/chat/completions"):
            return self.base_url
        return f"{self.base_url}/chat/completions"

    async def collaborate(self, ctx: AgentSessionContext) -> AgentStepResult:
        tools = manifest_to_openai_tools(ctx.manifest)
        allowed_actions = {tool["function"]["name"] for tool in tools}

        payload: dict[str, Any] = {
            "model": self.model,
            "messages": _build_agent_messages(ctx),
            "temperature": 0.2,
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        if self.extra_body:
            for key, value in self.extra_body.items():
                payload.setdefault(key, value)

        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        client = self.http_client or httpx.AsyncClient(timeout=self.timeout)
        owns_client = self.http_client is None
        try:
            response = await client.post(
                self.chat_completions_url,
                headers=headers,
                json=payload,
            )
            response.raise_for_status()
            try:
                data = response.json()
            except json.JSONDecodeError as exc:
                raise AgentResponseError("Провайдер вернул не-JSON ответ") from exc
        finally:
            if owns_client:
                await client.aclose()

        choices = data.get("choices") or []
        if not choices:
            raise AgentResponseError("Провайдер вернул пустой список choices")
        message = choices[0].get("message") or {}
        content = message.get("content") or ""

        tool_calls: list[ToolCall] = []
        for raw_call in message.get("tool_calls") or []:
            call = _raw_tool_call_to_tool_call(raw_call)
            if call is not None:
                tool_calls.append(call)

        proposals, warnings = _proposals_from_tool_calls(
            tool_calls,
            agent_id=self.agent_id,
            allowed_actions=allowed_actions,
        )

        return AgentStepResult(
            agent_id=self.agent_id,
            reply_text=content or "Предлагаю следующие изменения:",
            proposals=proposals,
            warnings=warnings,
        )


class WebhookAgent(BaseCollaborativeAgent):
    def __init__(
            self,
            agent_id: str,
            endpoint_url: str,
            supported_apps: list[str] | None = None,
            api_token: str = "",
            *,
            http_client: httpx.AsyncClient | None = None,
            timeout: float = 30.0,
    ):
        self.agent_id = agent_id
        self.endpoint_url = endpoint_url.rstrip("/")
        self.supported_apps = supported_apps or ["*"]
        self.api_token = api_token
        self.http_client = http_client
        self.timeout = timeout

    async def collaborate(self, ctx: AgentSessionContext) -> AgentStepResult:
        headers = {"Content-Type": "application/json"}
        if self.api_token:
            headers["Authorization"] = f"Bearer {self.api_token}"

        client = self.http_client or httpx.AsyncClient(timeout=self.timeout)
        owns_client = self.http_client is None
        try:
            response = await client.post(
                f"{self.endpoint_url}/collaborate",
                headers=headers,
                json=ctx.model_dump(mode="json"),
            )
            response.raise_for_status()
            try:
                data = response.json()
            except json.JSONDecodeError as exc:
                raise AgentResponseError("Webhook вернул не-JSON ответ") from exc
        finally:
            if owns_client:
                await client.aclose()

        data["agent_id"] = self.agent_id
        return AgentStepResult.model_validate(data)


class OptionalAgentHub:
    def __init__(
            self,
            ai_service: AIService | None = None,
            *,
            http_client: httpx.AsyncClient | None = None,
    ):
        self.enabled = os.getenv(
            "ENABLE_AGENT_COLLABORATION", "false"
        ).strip().lower() in {"1", "true", "yes", "on"}
        self._agents: dict[str, BaseCollaborativeAgent] = {}
        self._noop = NoOpAgent()
        self._http_client = http_client
        self._owns_http_client = http_client is None
        self._owns_ai_service = ai_service is None
        self._ai_service = ai_service or AIService(AIConfig.from_env())

        if self.enabled:
            self._auto_register_from_env()

    def _auto_register_from_env(self) -> None:
        provider = os.getenv("AGENT_PROVIDER", "none").strip().lower()
        if provider in {"openai", "openai-sdk", "openai_sdk", "sdk"}:
            if not self._ai_service.enabled:
                logger.warning(
                    "AGENT_PROVIDER=%s, но OpenAI SDK не настроен: нет OPENAI_API_KEY",
                    provider,
                )
                return
            self.register(
                OpenAISDKAgent(
                    ai_service=self._ai_service,
                    agent_id=os.getenv("AGENT_ID", "openai-sdk"),
                    supported_apps=[a.strip() for a in os.getenv("AGENT_SUPPORTED_APPS", "*").split(",") if a.strip()],
                )
            )
        elif provider in {"api", "openai-compatible", "compatible", "http"}:
            api_key = os.getenv("AGENT_API_KEY", "").strip() or os.getenv("OPENAI_API_KEY", "").strip()
            base_url = (
                    os.getenv("AGENT_API_BASE_URL", "").strip()
                    or os.getenv("OPENAI_BASE_URL", "").strip()
            )
            if not base_url:
                logger.warning("AGENT_PROVIDER=%s, но AGENT_API_BASE_URL не задан", provider)
                return
            model = os.getenv("AGENT_API_MODEL", "").strip() or os.getenv("OPENAI_MODEL", "gpt-4o-mini")
            extra_body = _parse_extra_body(
                os.getenv("AGENT_API_EXTRA_BODY", "").strip()
                or os.getenv("AI_EXTRA_BODY", "").strip(),
                "AGENT_API_EXTRA_BODY",
            )
            self.register(
                OpenAICompatibleAgent(
                    agent_id=os.getenv("AGENT_ID", "api-copilot"),
                    base_url=base_url,
                    api_key=api_key,
                    model=model,
                    supported_apps=[a.strip() for a in os.getenv("AGENT_SUPPORTED_APPS", "*").split(",") if a.strip()],
                    http_client=self._http_client,
                    timeout=_env_positive_float("AGENT_API_TIMEOUT_SECONDS", 60.0),
                    extra_body=extra_body,
                )
            )
        elif provider == "webhook":
            url = os.getenv("AGENT_WEBHOOK_URL", "").strip()
            if not url:
                logger.warning("AGENT_PROVIDER=webhook, но AGENT_WEBHOOK_URL не задан")
                return
            self.register(
                WebhookAgent(
                    agent_id=os.getenv("AGENT_ID", "external-webhook-agent"),
                    endpoint_url=url,
                    api_token=os.getenv("AGENT_API_KEY", ""),
                    http_client=self._http_client,
                )
            )

    def register(self, agent: BaseCollaborativeAgent) -> None:
        self._agents[agent.agent_id] = agent

    def list_agents(self, app_id: str | None = None) -> list[dict[str, Any]]:
        if not self.enabled:
            return []
        result = []
        for agent in self._agents.values():
            if app_id is None or "*" in agent.supported_apps or app_id in agent.supported_apps:
                result.append({"agent_id": agent.agent_id, "supported_apps": agent.supported_apps})
        return result

    def resolve(self, agent_id: str | None = None) -> BaseCollaborativeAgent:
        if not self.enabled:
            return self._noop
        if agent_id:
            return self._agents.get(agent_id, self._noop)
        return next(iter(self._agents.values()), self._noop)

    async def aclose(self) -> None:
        if self._owns_ai_service:
            await self._ai_service.aclose()
        if self._http_client is not None and self._owns_http_client:
            await self._http_client.aclose()

    @property
    def agents_map(self) -> dict[str, BaseCollaborativeAgent]:
        return self._agents
