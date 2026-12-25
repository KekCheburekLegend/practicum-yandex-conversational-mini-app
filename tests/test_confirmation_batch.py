from __future__ import annotations

import asyncio

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from core.base_storage import BaseAppStore
from core.database import Base
from models.tables import AppSession, AuditEvent, Conversation, StateVersion, User


class DummyStore(BaseAppStore):
    app_id = "dummy"
    critical_actions = frozenset({"add_item"})

    def build_ui(self, payload):
        return {}


def test_approving_one_confirmation_rebases_pending_siblings():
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
                db.add(User(id="user-1", username="tester", display_name="Tester", role="student"))
                db.add(Conversation(id="conv-1", user_id="user-1", title="Пакет"))
                db.add(
                    AppSession(
                        id="session-1",
                        conversation_id="conv-1",
                        app_id="dummy",
                        app_version="1.0.0",
                        state_schema_version="1.0",
                        current_version=1,
                    )
                )
                db.add(
                    StateVersion(
                        app_session_id="session-1",
                        state_version=1,
                        action_name="init",
                        ui_schema={},
                        payload={"items": []},
                    )
                )
                await db.commit()

                store = DummyStore(db)
                _, _, first = await store.commit_action(
                    session_id="session-1",
                    user_id="user-1",
                    expected_version=1,
                    action_name="add_item",
                    operation_dump={"action": "add_item", "value": "a"},
                    compute_next_payload=lambda payload: payload,
                )
                _, _, second = await store.commit_action(
                    session_id="session-1",
                    user_id="user-1",
                    expected_version=1,
                    action_name="add_item",
                    operation_dump={"action": "add_item", "value": "b"},
                    compute_next_payload=lambda payload: payload,
                )
                assert first and second

                def apply_approved(payload, op_args):
                    items = [*payload.get("items", []), op_args["value"]]
                    return {**payload, "items": items}, None

                session_row, state_row, _ = await store.resolve_confirmation(
                    session_id="session-1",
                    confirmation_id=first["id"],
                    approved=True,
                    apply_approved_operation=apply_approved,
                )
                assert session_row.current_version == 2
                assert state_row.payload == {"items": ["a"]}

                second_audit = (
                    await db.execute(
                        select(AuditEvent).where(AuditEvent.id == int(second["id"]))
                    )
                ).scalar_one()
                await db.refresh(second_audit)
                assert second_audit.state_version == 2
                assert second_audit.decision == "pending"

                session_row, state_row, _ = await store.resolve_confirmation(
                    session_id="session-1",
                    confirmation_id=second["id"],
                    approved=True,
                    apply_approved_operation=apply_approved,
                )
                assert session_row.current_version == 3
                assert state_row.payload == {"items": ["a", "b"]}
        finally:
            await engine.dispose()

    asyncio.run(scenario())
