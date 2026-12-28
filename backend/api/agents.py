from __future__ import annotations

from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, HttpUrl
from sqlalchemy import select

from core.database import AsyncSessionLocal
from core.intent import new_session_answer, requests_new_session
from core.rate_limit import enforce_ai_rate_limit
from core.security import CurrentUserDep, forward_auth_headers
from models.tables import AppSession
from registry.actions import build_agent_manifest
from registry.app import RegistryDep
from services.agent_hub import (
    AgentResponseError,
    AgentSessionContext,
    OpenAICompatibleAgent,
    OpenAISDKAgent,
    OptionalAgentHub,
    WebhookAgent,
)
from services.ai_client import AIConfig, AIError, AITimeoutError
from services.llm_connections import get_active_connection, get_connection_service

router = APIRouter(prefix="/api/v1/agents", tags=["agents"])


class RegisterApiAgentRequest(BaseModel):
    agent_id: str = Field(min_length=1, max_length=64, examples=["api-copilot"])
    base_url: HttpUrl = Field(default="https://api.openai.com/v1")
    api_key: str = Field(min_length=1)
    model: str = Field(default="gpt-4o-mini")
    supported_apps: list[str] = Field(default=["*"])


class RegisterWebhookAgentRequest(BaseModel):
    agent_id: str = Field(min_length=1, max_length=64, examples=["langgraph-worker"])
    endpoint_url: HttpUrl
    api_token: str = Field(default="")
    supported_apps: list[str] = Field(default=["*"])


class CollaborateRequest(BaseModel):
    app_id: str = Field(examples=["research-board"])
    session_id: str
    expected_version: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Версия, которую видел клиент. `None` — сервер берёт текущую: "
            "оптимистичная блокировка всё равно проверяется при применении."
        ),
    )
    user_instruction: str = Field(min_length=1, max_length=4000)
    agent_id: str | None = Field(default=None)
    auto_apply_safe: bool = Field(
        default=True,
        description="Применять безопасные операции сразу, а критические отправлять в confirmation gate",
    )


class CollaborateResponse(BaseModel):
    status: str
    agent_id: str
    reply_text: str
    state_version: int
    applied_operations: list[dict[str, Any]] = Field(default_factory=list)
    pending_confirmations: list[dict[str, Any]] = Field(default_factory=list)
    rejected_operations: list[dict[str, Any]] = Field(default_factory=list)
    proposed_operations: list[dict[str, Any]] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    handoff_to_app: str | None = None


def get_agent_hub(request: Request) -> OptionalAgentHub:
    hub: OptionalAgentHub | None = getattr(request.app.state, "agent_hub", None)
    if hub is None:
        raise HTTPException(status_code=503, detail="OptionalAgentHub не инициализирован")
    return hub


# Data Explorer применяет безопасные изменения конфигурации через PUT,
# а критические действия — через POST /actions. Остальные mini-app принимают
# операцию целиком в POST /actions.
_EXPLORER_ACTIONS = {"reset_configuration", "export"}
_EXPLORER_FILTER_OPERATORS = {"eq", "contains", "gte", "lte"}


def _explorer_configuration(
    operation: dict[str, Any],
    current_configuration: dict[str, Any],
) -> dict[str, Any]:
    """Переводит операцию агента в актуальную конфигурацию Data Explorer."""
    configuration: dict[str, Any] = {
        "filters": list(current_configuration.get("filters") or []),
        "group_by": current_configuration.get("group_by"),
        "what_if": current_configuration.get("what_if"),
    }
    action = operation.get("action")

    if action == "set_filter":
        operator = operation.get("operator")
        if operator not in _EXPLORER_FILTER_OPERATORS:
            raise ValueError(
                f"Оператор фильтра '{operator}' не поддерживается Data Explorer. "
                f"Доступны: {sorted(_EXPLORER_FILTER_OPERATORS)}"
            )
        configuration["filters"].append(
            {
                "column": operation.get("column"),
                "operator": operator,
                "value": operation.get("value"),
            }
        )
    elif action == "set_group_by":
        configuration["group_by"] = operation.get("group_column")
    elif action == "set_what_if":
        configuration["what_if"] = {
            "column": operation.get("parameter"),
            "operation": "multiply",
            "value": operation.get("multiplier"),
        }
    else:
        raise ValueError(
            f"Действие '{action}' не поддерживается API Data Explorer. "
            "Доступны: set_filter, set_group_by, set_what_if, export."
        )
    return configuration


async def _send_operation(
    internal_client: httpx.AsyncClient,
    *,
    app_id: str,
    base_api_path: str,
    session_id: str,
    expected_version: int,
    operation: dict[str, Any],
    current_state: dict[str, Any],
) -> httpx.Response:
    action = operation.get("action")
    if app_id != "data-explorer":
        return await internal_client.post(
            f"{base_api_path}/{session_id}/actions",
            json={"expected_version": expected_version, "operation": operation},
        )

    if action in _EXPLORER_ACTIONS:
        return await internal_client.post(
            f"{base_api_path}/{session_id}/actions",
            json={"expected_version": expected_version, "action": action},
        )

    configuration = _explorer_configuration(
        operation,
        current_state.get("configuration") or {},
    )
    return await internal_client.put(
        f"{base_api_path}/{session_id}",
        json={"expected_version": expected_version, "configuration": configuration},
    )



@router.get("/status")
async def get_agents_status(
        app_id: str | None = None,
        hub: OptionalAgentHub = Depends(get_agent_hub),
):
    """Возвращает статус режима совместной работы и список доступных ИИ-агентов для UI."""
    return {
        "enabled": hub.enabled,
        "agents": hub.list_agents(app_id=app_id),
    }


@router.post("/register/api", status_code=201)
async def register_api_agent(
        body: RegisterApiAgentRequest,
        current_user: CurrentUserDep,
        hub: OptionalAgentHub = Depends(get_agent_hub),
):
    if not hub.enabled:
        raise HTTPException(
            status_code=400,
            detail="Совместная работа с агентами отключена (ENABLE_AGENT_COLLABORATION=false)",
        )

    agent = OpenAICompatibleAgent(
        agent_id=body.agent_id,
        base_url=str(body.base_url),
        api_key=body.api_key,
        model=body.model,
        supported_apps=body.supported_apps,
    )
    hub.register(agent)
    return {"status": "registered", "agent_id": body.agent_id, "type": "api"}


@router.post("/register/webhook", status_code=201)
async def register_webhook_agent(
        body: RegisterWebhookAgentRequest,
        current_user: CurrentUserDep,
        hub: OptionalAgentHub = Depends(get_agent_hub),
):
    if not hub.enabled:
        raise HTTPException(
            status_code=400,
            detail="Совместная работа с агентами отключена (ENABLE_AGENT_COLLABORATION=false)",
        )

    agent = WebhookAgent(
        agent_id=body.agent_id,
        endpoint_url=str(body.endpoint_url),
        supported_apps=body.supported_apps,
        api_token=body.api_token,
    )
    hub.register(agent)
    return {"status": "registered", "agent_id": body.agent_id, "type": "webhook"}


@router.post("/collaborate", response_model=CollaborateResponse)
async def collaborate_with_agent(
        body: CollaborateRequest,
        request: Request,
        registry: RegistryDep,
        current_user: CurrentUserDep,
        hub: OptionalAgentHub = Depends(get_agent_hub),
) -> CollaborateResponse:
    manifest_model = registry.get(body.app_id)
    if manifest_model is None:
        raise HTTPException(status_code=404, detail=f"Неизвестное приложение: '{body.app_id}'")

    # «Нужна новая сессия» — команда оболочке, а не операция mini-app. Раньше
    # такой запрос уходил агенту, и тот предлагал удалить задачи текущего
    # плана. Отвечаем сразу, без провайдера и без списания лимита: оболочка
    # откроет экран запуска приложения.
    if requests_new_session(body.user_instruction):
        return CollaborateResponse(
            status="new_session",
            agent_id="studio",
            reply_text=new_session_answer(body.app_id, manifest_model.title),
            state_version=body.expected_version or 0,
        )

    # Пользовательское подключение LLM из настроек важнее глобального агента:
    # выбранная модель должна работать и в чате, и в действиях ассистента.
    # Явно указанный agent_id по-прежнему уходит в глобальный hub.
    user_connection = None
    if body.agent_id is None:
        user_connection = await get_active_connection(current_user.id, AsyncSessionLocal)

    if not hub.enabled and user_connection is None:
        return CollaborateResponse(
            status="disabled",
            agent_id="none",
            reply_text="Режим ИИ-агента отключён в настройках сервера.",
            state_version=body.expected_version or 0,
        )

    enforce_ai_rate_limit(current_user)

    if user_connection is not None:
        defaults_service = getattr(request.app.state, "ai_service", None)
        defaults = getattr(defaults_service, "config", None)
        if not isinstance(defaults, AIConfig):
            defaults = AIConfig()
        user_service = await get_connection_service(user_connection, defaults)
        agent = OpenAISDKAgent(
            ai_service=user_service,
            agent_id="user-model",
            supported_apps=["*"],
        )
    else:
        agent = hub.resolve(body.agent_id)
    if agent.agent_id == "none":
        return CollaborateResponse(
            status="no_agent",
            agent_id="none",
            reply_text="Ни один ИИ-агент не подключён. Зарегистрируйте агента или работайте вручную.",
            state_version=body.expected_version or 0,
        )

    if "*" not in agent.supported_apps and body.app_id not in agent.supported_apps:
        raise HTTPException(
            status_code=422,
            detail=f"Агент '{agent.agent_id}' не поддерживает приложение '{body.app_id}'",
        )

    manifest = build_agent_manifest(manifest_model)
    base_api_path = manifest["endpoints"]["base_path"] or f"/api/{body.app_id}/sessions"

    auth_headers = forward_auth_headers(request)

    transport = httpx.ASGITransport(app=request.app)
    async with httpx.AsyncClient(
            transport=transport,
            base_url="http://internal-app",
            headers=auth_headers,
    ) as internal_client:
        state_resp = await internal_client.get(f"{base_api_path}/{body.session_id}")
        if state_resp.status_code != 200:
            try:
                detail = state_resp.json().get("detail", state_resp.text)
            except ValueError:
                detail = state_resp.text
            raise HTTPException(status_code=state_resp.status_code, detail=detail)

        # Все три mini-app возвращают view {"state": envelope, ...}.
        # Оставляем совместимость и с прямым envelope на случай будущих изменений.
        state_view = state_resp.json()
        envelope = state_view.get("state", state_view)
        current_version = envelope["state_version"]
        if body.expected_version is not None and current_version != body.expected_version:
            raise HTTPException(
                status_code=409,
                detail=f"Конфликт версий: ожидалась {body.expected_version}, актуальная {current_version}",
            )

        conversation_id = envelope.get("conversation_id")
        if not conversation_id:
            # A short session on purpose: this request must not keep a
            # transaction open while the external model is thinking.  Postgres
            # closes idle-in-transaction connections after
            # ``idle_in_transaction_session_timeout``, and the teardown would
            # then fail with InterfaceError instead of the real AI error.
            async with AsyncSessionLocal() as lookup_db:
                conv_res = await lookup_db.execute(
                    select(AppSession.conversation_id).where(AppSession.id == body.session_id)
                )
                conversation_id = conv_res.scalar_one_or_none()

        ctx = AgentSessionContext(
            session_id=body.session_id,
            conversation_id=conversation_id,
            app_id=body.app_id,
            state_version=current_version,
            user_instruction=body.user_instruction,
            current_state=envelope["payload"],
            manifest=manifest,
        )

        try:
            agent_result = await agent.collaborate(ctx)
        except AITimeoutError as exc:
            if user_connection is not None:
                detail = f"Модель «{user_connection.name}» не ответила вовремя: {exc}"
            else:
                detail = f"ИИ-провайдер не ответил вовремя: {exc}"
            raise HTTPException(status_code=504, detail=detail) from exc
        except (AIError, AgentResponseError, httpx.HTTPError) as exc:
            if user_connection is not None:
                detail = (
                    f"Модель «{user_connection.name}» не смогла выполнить действие: {exc}. "
                    "Проверьте поддержку инструментов (tool calling) кнопкой «Проверить» "
                    "в настройках → «Модели ИИ» или вернитесь на «Модель студии»."
                )
            else:
                detail = f"Ошибка внешнего ИИ-агента: {exc}"
            raise HTTPException(status_code=502, detail=detail) from exc

        applied: list[dict[str, Any]] = []
        pending: list[dict[str, Any]] = []
        rejected: list[dict[str, Any]] = []
        proposed = [
            {"operation": proposal.operation, "rationale": proposal.rationale}
            for proposal in agent_result.proposals
        ]

        if body.auto_apply_safe:
            current_payload = envelope["payload"]
            for proposal in agent_result.proposals:
                try:
                    act_resp = await _send_operation(
                        internal_client,
                        app_id=body.app_id,
                        base_api_path=base_api_path,
                        session_id=body.session_id,
                        expected_version=current_version,
                        operation=proposal.operation,
                        current_state=current_payload,
                    )
                except ValueError as exc:
                    rejected.append(
                        {
                            "operation": proposal.operation,
                            "error": str(exc),
                        }
                    )
                    continue

                try:
                    act_data = act_resp.json()
                except ValueError:
                    act_data = {}

                # board/planner/explorer: 200 = применили, 202 = нужна подтверждающая заявка.
                if act_resp.status_code == 202:
                    confirmation = act_data.get("confirmation") or {}
                    confirmation_id = confirmation.get("id") or act_data.get("confirmation_id")
                    pending.append(
                        {
                            "confirmation_id": confirmation_id,
                            "operation": proposal.operation,
                            "rationale": proposal.rationale,
                            "expected_version": confirmation.get("expected_version", current_version),
                        }
                    )
                elif act_resp.status_code == 200:
                    state = act_data.get("state") or act_data
                    new_version = state.get("state_version", current_version)
                    current_version = new_version
                    # Переносим актуальный payload в следующую операцию, иначе
                    # Data Explorer строит каждый фильтр от исходной конфигурации
                    # и предыдущие изменения теряются.
                    if isinstance(state.get("payload"), dict):
                        current_payload = state["payload"]
                    applied.append(
                        {
                            "operation": proposal.operation,
                            "rationale": proposal.rationale,
                        }
                    )
                else:
                    rejected.append(
                        {
                            "operation": proposal.operation,
                            "error": act_data.get("detail", act_resp.text),
                        }
                    )

        return CollaborateResponse(
            status="completed",
            agent_id=agent_result.agent_id,
            reply_text=agent_result.reply_text,
            state_version=current_version,
            applied_operations=applied,
            pending_confirmations=pending,
            rejected_operations=rejected,
            proposed_operations=proposed,
            warnings=agent_result.warnings,
            handoff_to_app=agent_result.handoff_to_app,
        )
