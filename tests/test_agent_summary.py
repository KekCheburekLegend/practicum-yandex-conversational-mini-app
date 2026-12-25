"""Восстановление результата агента и сверка подтверждений в истории."""

from __future__ import annotations

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from core.database import Base
from models.tables import AppSession, AuditEvent, Conversation, Message, StateVersion, User
from runtime.conversations import get_history
from services.agent_summary import (
    REJECTED_BY_USER_ERROR,
    STALE_CONFIRMATION_ERROR,
    reconcile_agent_payload,
)


def _payload() -> dict:
    return {
        "app_id": "project-planner",
        "status": "completed",
        "agent_id": "studio",
        "reply_text": "План обновлён.",
        "state_version": 5,
        "applied_operations": [
            {"operation": {"action": "add_task"}, "rationale": "Безопасная операция"},
        ],
        "pending_confirmations": [
            {
                "confirmation_id": "11",
                "operation": {"action": "delete_task", "task_id": "t1"},
                "rationale": "Удалить дубликат",
            },
            {
                "confirmation_id": "12",
                "operation": {"action": "bulk_shift_durations"},
                "rationale": "Сдвинуть сроки",
            },
            {
                "confirmation_id": "13",
                "operation": {"action": "export"},
                "rationale": "Выгрузить план",
            },
            {
                "confirmation_id": "14",
                "operation": {"action": "delete_task", "task_id": "t2"},
                "rationale": "Ещё одна задача",
            },
            {
                "confirmation_id": None,
                "operation": {"action": "delete_task", "task_id": "t3"},
            },
        ],
        "rejected_operations": [],
        "proposed_operations": [],
        "warnings": [],
        "handoff_to_app": None,
    }


def test_reconcile_agent_payload_applies_audit_and_version_state():
    reconciled = reconcile_agent_payload(
        _payload(),
        session_version=5,
        audits={
            "11": {"decision": "executed", "state_version": 4},
            "12": {"decision": "rejected", "state_version": 4},
            # Подтвердить нельзя: сессия уже перешла на версию 5.
            "13": {"decision": "pending", "state_version": 3},
            # Ещё актуально: ожидает на текущей версии.
            "14": {"decision": "pending", "state_version": 5},
        },
    )

    assert reconciled is not None
    assert [item["operation"] for item in reconciled["applied_operations"]] == [
        {"action": "add_task"},
        {"action": "delete_task", "task_id": "t1"},
    ]
    assert [item.get("confirmation_id") for item in reconciled["pending_confirmations"]] == [
        "14",
        None,
    ]
    assert reconciled["pending_confirmations"][0]["expected_version"] == 5
    assert reconciled["state_version"] == 5
    assert reconciled["rejected_operations"] == [
        {
            "operation": {"action": "bulk_shift_durations"},
            "rationale": "Сдвинуть сроки",
            "error": REJECTED_BY_USER_ERROR,
        },
        {
            "operation": {"action": "export"},
            "rationale": "Выгрузить план",
            "error": STALE_CONFIRMATION_ERROR,
        },
    ]


def test_reconcile_agent_payload_leaves_unknown_or_empty_payloads_alone():
    assert reconcile_agent_payload(None, session_version=1, audits={}) is None

    payload = _payload()
    # Без записей аудита ничего не решено: ожидающие пункты остаются на карточке.
    unchanged = reconcile_agent_payload(payload, session_version=5, audits={})
    assert unchanged is not None
    assert unchanged["pending_confirmations"] == payload["pending_confirmations"]
    assert unchanged["applied_operations"] == payload["applied_operations"]
    assert unchanged["rejected_operations"] == []

    no_pending = {**payload, "pending_confirmations": []}
    assert reconcile_agent_payload(no_pending, session_version=5, audits={}) is no_pending


def test_history_returns_reconciled_agent_payload_for_a_reloaded_card():
    async def scenario() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        session_factory = async_sessionmaker(engine, expire_on_commit=False)
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        try:
            async with session_factory() as db:
                user = User(
                    id="user-1",
                    username="tester",
                    display_name="Tester",
                    role="student",
                )
                db.add(user)
                db.add(Conversation(id="conv-1", user_id="user-1", title="План"))
                db.add(
                    AppSession(
                        id="session-1",
                        conversation_id="conv-1",
                        app_id="project-planner",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        current_version=6,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-1",
                        state_version=6,
                        action_name="delete_task",
                        ui_schema={},
                        payload={},
                    )
                )
                db.add(
                    AuditEvent(
                        id=101,
                        user_id="user-1",
                        conversation_id="conv-1",
                        app_session_id="session-1",
                        state_version=5,
                        operation_type="delete_task",
                        decision="executed",
                        operation_args={"action": "delete_task", "task_id": "t1"},
                    )
                )
                db.add(
                    AuditEvent(
                        id=102,
                        user_id="user-1",
                        conversation_id="conv-1",
                        app_session_id="session-1",
                        state_version=5,
                        operation_type="bulk_shift_durations",
                        decision="pending",
                        operation_args={"action": "bulk_shift_durations"},
                    )
                )
                db.add(
                    Message(
                        conversation_id="conv-1",
                        role="studio",
                        content="План обновлён.\n\nЖдут подтверждения: 2.",
                        app_session_id="session-1",
                        state_version=5,
                        agent_payload={
                            "app_id": "project-planner",
                            "status": "completed",
                            "agent_id": "studio",
                            "reply_text": "План обновлён.",
                            "state_version": 5,
                            "applied_operations": [],
                            "pending_confirmations": [
                                {
                                    "confirmation_id": "101",
                                    "operation": {"action": "delete_task", "task_id": "t1"},
                                    "rationale": "Удалить дубликат",
                                },
                                {
                                    "confirmation_id": "102",
                                    "operation": {"action": "bulk_shift_durations"},
                                    "rationale": "Сдвиг",
                                },
                            ],
                            "rejected_operations": [],
                            "proposed_operations": [],
                            "warnings": [],
                            "handoff_to_app": None,
                        },
                    )
                )
                await db.commit()

            async with session_factory() as db:
                history = await get_history("conv-1", user, db)

            message = history["messages"][0]
            agent = message["agent_payload"]
            assert agent["app_id"] == "project-planner"
            assert [
                item["operation"] for item in agent["applied_operations"]
            ] == [{"action": "delete_task", "task_id": "t1"}]
            assert agent["pending_confirmations"] == []
            assert agent["rejected_operations"] == [
                {
                    "operation": {"action": "bulk_shift_durations"},
                    "rationale": "Сдвиг",
                    "error": STALE_CONFIRMATION_ERROR,
                }
            ]
            # Текстовый итог рядом с карточкой обновляется под новое состояние.
            assert "Применено операций: 1." in message["content"]
            assert "Отклонено: 1." in message["content"]
            assert "Ждут подтверждения" not in message["content"]
        finally:
            await engine.dispose()

    asyncio.run(scenario())
