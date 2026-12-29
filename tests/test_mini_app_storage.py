"""Database-backed unit tests for mini-app storage invariants (SQLite)."""
from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from core.base_storage import StoreNotFound
from core.database import Base
from explorer.dataset import parse_dataset
from explorer.models import Configuration, SaveState
from explorer.storage import ExplorerStore
from explorer.ui import make_ui_schema
from models.tables import Conversation, User
from project_planner.model import ActionRequest, Decision, Plan, Task
from project_planner.planner import InvalidAction
from project_planner.storage import PlanStore

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


def _run(scenario):
    async def wrapper() -> None:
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
                db.add(User(id="user-2", username="other", display_name="Other", role="student"))
                await db.commit()
                await scenario(db)
        finally:
            await engine.dispose()

    asyncio.run(wrapper())


def test_create_session_rejects_foreign_conversation_id():
    async def scenario(db) -> None:
        db.add(Conversation(id="conv-owned", user_id="user-1", title="Owned"))
        await db.commit()
        store = PlanStore(db)
        plan = Plan(title="Plan", tasks=[Task(id="a", title="A", duration_days=1)])

        with pytest.raises(StoreNotFound):
            await store.create("conv-owned", "user-2", plan)

        envelope = await store.create("conv-owned", "user-1", plan)
        assert envelope.session_id

    _run(scenario)


def test_plan_store_apply_turns_pydantic_errors_into_invalid_action():
    async def scenario(db) -> None:
        db.add(Conversation(id="conv-1", user_id="user-1", title="Plan"))
        await db.commit()
        store = PlanStore(db)
        plan = Plan(
            title="Plan",
            tasks=[
                Task(id="a", title="A", duration_days=1),
                Task(id="b", title="B", duration_days=1),
            ],
        )
        envelope = await store.create("conv-1", "user-1", plan)

        unknown_task = ActionRequest(
            expected_version=1,
            operation={
                "action": "add_dependency",
                "dependency": {
                    "id": "a-ghost",
                    "from_task_id": "a",
                    "to_task_id": "ghost",
                },
            },
        )
        with pytest.raises(InvalidAction) as unknown_error:
            await store.apply(envelope.session_id, "user-1", unknown_task)
        assert "unknown task" in str(unknown_error.value).lower()

        first_link = ActionRequest(
            expected_version=1,
            operation={
                "action": "add_dependency",
                "dependency": {
                    "id": "a-b",
                    "from_task_id": "a",
                    "to_task_id": "b",
                },
            },
        )
        linked, confirmation = await store.apply(envelope.session_id, "user-1", first_link)
        assert confirmation is None
        assert linked.state_version == 2

        duplicate_pair = ActionRequest(
            expected_version=2,
            operation={
                "action": "add_dependency",
                "dependency": {
                    "id": "a-b-2",
                    "from_task_id": "a",
                    "to_task_id": "b",
                },
            },
        )
        with pytest.raises(InvalidAction) as duplicate_error:
            await store.apply(envelope.session_id, "user-1", duplicate_pair)
        assert "duplicate dependency" in str(duplicate_error.value).lower()
        current, _ = await store.get(envelope.session_id)
        assert current.state_version == 2

    _run(scenario)


def test_plan_store_export_confirmation_returns_current_envelope():
    async def scenario(db) -> None:
        db.add(Conversation(id="conv-1", user_id="user-1", title="Plan"))
        await db.commit()
        store = PlanStore(db)
        plan = Plan(title="Export plan", tasks=[Task(id="a", title="A", duration_days=2)])
        envelope = await store.create("conv-1", "user-1", plan)

        request = ActionRequest(expected_version=1, operation={"action": "export"})
        pending_state, confirmation = await store.apply(envelope.session_id, "user-1", request)
        assert pending_state.state_version == 1
        assert confirmation is not None
        assert confirmation["status"] == "pending"

        decided_state, result = await store.decide(
            envelope.session_id,
            confirmation["id"],
            Decision(decision="approve", expected_version=1),
        )
        assert decided_state.state_version == 1
        assert result["status"] == "executed"
        assert result["operation"]["action"] == "export"
        exported = result["export"]
        assert exported["state_version"] == envelope.state_version
        assert exported["payload"]["title"] == "Export plan"
        # The envelope must describe the actual exported state, not a default.
        assert exported["updated_at"] == envelope.model_dump(mode="json")["updated_at"]

    _run(scenario)


def test_explorer_reset_confirmation_is_atomic_and_rebuilds_ui_schema():
    async def scenario(db) -> None:
        db.add(Conversation(id="conv-1", user_id="user-1", title="Data"))
        await db.commit()
        raw = (FIXTURES / "data-explorer" / "sales.csv").read_bytes()
        parsed = parse_dataset("sales.csv", raw)
        store = ExplorerStore(db)
        app_session, initial_state, dataset = await store.create(
            "user-1", "conv-1", "sales.csv", raw, parsed,
        )
        assert initial_state.state_version == 1

        saved_session, saved_state = await store.save(
            app_session,
            dataset,
            "user-1",
            SaveState(
                expected_version=1,
                configuration={
                    "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
                    "group_by": "category",
                },
            ),
        )
        assert saved_state.state_version == 2
        assert saved_state.payload["configuration"]["filters"]

        pending_session, pending_state, confirmation = await store.request_critical_action(
            saved_session, "user-1", 2, "reset_configuration",
        )
        assert pending_state.state_version == 2
        assert confirmation is not None
        assert confirmation["status"] == "pending"

        reset_session, reset_state, result = await store.decide(
            pending_session,
            dataset,
            confirmation["id"],
            True,
        )
        assert reset_session.current_version == 3
        assert reset_state.state_version == 3
        assert result["status"] == "executed"
        assert result["reset"] is True
        assert reset_state.payload["configuration"] == Configuration().model_dump(mode="json")
        expected_schema = make_ui_schema(
            dataset.parsed_dataset,
            Configuration(),
            reset_state.payload["aggregates"],
        )
        assert reset_state.ui_schema == expected_schema

    _run(scenario)
