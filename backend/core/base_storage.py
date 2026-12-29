from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from models import AppSession, AuditEvent, Conversation, StateVersion


class StoreNotFound(Exception):
    pass


class StoreConflict(Exception):
    pass


class BaseAppStore:
    app_id: str
    app_version: str = "1.0.0"
    state_schema_version: str = "1.0"
    algorithm_version: str = "1.0.0"
    critical_actions: frozenset[str] = frozenset()

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    def build_ui(self, payload: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError

    async def create_session(
            self,
            conversation_id: str,
            user_id: str,
            initial_payload: dict[str, Any],
            title: str | None = None,
            dataset_id: str | None = None,
            *,
            ui_schema: dict[str, Any] | None = None,
    ) -> tuple[AppSession, StateVersion]:
        c_res = await self.db.execute(select(Conversation).where(Conversation.id == conversation_id))
        conversation = c_res.scalar_one_or_none()
        if conversation is None:
            self.db.add(Conversation(id=conversation_id, user_id=user_id, title=title or self.app_id))
            await self.db.flush()
        elif conversation.user_id != user_id:
            raise StoreNotFound("Conversation not found")

        session_row = AppSession(
            id=str(uuid4()),
            conversation_id=conversation_id,
            dataset_id=dataset_id,
            app_id=self.app_id,
            app_version=self.app_version,
            state_schema_version=self.state_schema_version,
            algorithm_version=self.algorithm_version,
            current_version=1,
        )
        self.db.add(session_row)
        await self.db.flush()

        state_row = StateVersion(
            app_session_id=session_row.id,
            state_version=1,
            action_name="init",
            ui_schema=ui_schema if ui_schema is not None else self.build_ui(initial_payload),
            payload=initial_payload,
        )
        self.db.add(state_row)
        await self.db.commit()
        await self.db.refresh(session_row)
        await self.db.refresh(state_row)
        return session_row, state_row

    async def get_session_state(
            self, session_id: str, version: int | None = None
    ) -> tuple[AppSession, StateVersion]:
        s_res = await self.db.execute(
            select(AppSession).where(AppSession.id == session_id, AppSession.app_id == self.app_id)
        )
        session_row = s_res.scalar_one_or_none()
        if session_row is None:
            raise StoreNotFound("Session not found")

        target_ver = session_row.current_version if version is None else version
        v_res = await self.db.execute(
            select(StateVersion).where(
                StateVersion.app_session_id == session_id,
                StateVersion.state_version == target_ver,
            )
        )
        state_row = v_res.scalar_one_or_none()
        if state_row is None:
            raise StoreNotFound("State version not found")

        return session_row, state_row

    async def _load_locked_current(self, session_id: str) -> tuple[AppSession, StateVersion]:
        s_res = await self.db.execute(
            select(AppSession)
            .where(AppSession.id == session_id, AppSession.app_id == self.app_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        session_row = s_res.scalar_one_or_none()
        if session_row is None:
            raise StoreNotFound("Session not found")

        v_res = await self.db.execute(
            select(StateVersion).where(
                StateVersion.app_session_id == session_id,
                StateVersion.state_version == session_row.current_version,
            )
        )
        state_row = v_res.scalar_one()
        return session_row, state_row

    async def commit_action(
            self,
            session_id: str,
            user_id: str,
            expected_version: int,
            action_name: str,
            operation_dump: dict[str, Any],
            compute_next_payload: Callable[[dict[str, Any]], dict[str, Any]],
            *,
            build_ui: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> tuple[AppSession, StateVersion, dict[str, Any] | None]:
        session_row, current_state = await self._load_locked_current(session_id)

        if expected_version != session_row.current_version:
            raise StoreConflict("State version changed. Load the current state and retry.")

        next_payload = compute_next_payload(current_state.payload)

        if action_name not in self.critical_actions:
            new_ver = session_row.current_version + 1
            new_state = StateVersion(
                app_session_id=session_id,
                state_version=new_ver,
                action_name=action_name,
                ui_schema=(build_ui or self.build_ui)(next_payload),
                payload=next_payload,
            )
            session_row.current_version = new_ver
            self.db.add(new_state)
            await self.db.commit()
            await self.db.refresh(session_row)
            await self.db.refresh(new_state)
            return session_row, new_state, None

        audit = AuditEvent(
            user_id=user_id,
            conversation_id=session_row.conversation_id,
            app_session_id=session_id,
            state_version=session_row.current_version,
            operation_type=action_name,
            decision="pending",
            operation_args=operation_dump,
        )
        self.db.add(audit)
        await self.db.commit()
        await self.db.refresh(audit)

        return session_row, current_state, {
            "id": str(audit.id),
            "status": "pending",
            "expected_version": session_row.current_version,
            "operation": operation_dump,
        }

    async def resolve_confirmation(
            self,
            session_id: str,
            confirmation_id: str,
            approved: bool,
            apply_approved_operation: Callable[
                [dict[str, Any], dict[str, Any]], tuple[dict[str, Any], dict[str, Any] | None]],
            *,
            build_ui: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> tuple[AppSession, StateVersion, dict[str, Any]]:
        if not confirmation_id.isdigit():
            raise StoreNotFound("Confirmation not found")

        session_row, current_state = await self._load_locked_current(session_id)

        a_res = await self.db.execute(
            select(AuditEvent).where(
                AuditEvent.id == int(confirmation_id),
                AuditEvent.app_session_id == session_id,
            )
        )
        audit_row = a_res.scalar_one_or_none()
        if audit_row is None:
            raise StoreNotFound("Confirmation not found")
        if audit_row.decision != "pending":
            raise StoreConflict("Confirmation was already decided")

        result: dict[str, Any] = {
            "id": confirmation_id,
            "operation": audit_row.operation_args,
        }

        if not approved:
            audit_row.decision = "rejected"
            audit_row.resolved_at = datetime.now(UTC)
            audit_row.result_summary = {"status": "rejected"}
            await self.db.commit()
            result["status"] = "rejected"
            return session_row, current_state, result

        if audit_row.state_version != session_row.current_version:
            audit_row.decision = "stale"
            audit_row.resolved_at = datetime.now(UTC)
            audit_row.result_summary = {"status": "stale", "current_version": session_row.current_version}
            await self.db.commit()
            raise StoreConflict("State version changed after the confirmation request. Request a new confirmation.")

        next_payload, extra_result = apply_approved_operation(current_state.payload, audit_row.operation_args)
        if extra_result:
            result.update(extra_result)

        active_state = current_state
        if next_payload != current_state.payload:
            old_ver = session_row.current_version
            new_ver = old_ver + 1
            active_state = StateVersion(
                app_session_id=session_id,
                state_version=new_ver,
                action_name=audit_row.operation_type,
                ui_schema=(build_ui or self.build_ui)(next_payload),
                payload=next_payload,
            )
            session_row.current_version = new_ver
            self.db.add(active_state)
            await self.db.flush()
            # Подтверждения из того же пакета созданы на старой версии, но
            # пользователь всё ещё может применить их по одному: переносим их
            # ожидаемую версию, чтобы ручное изменение состояния не смешивалось
            # с последовательным подтверждением операций агента.
            await self.db.execute(
                update(AuditEvent)
                .where(
                    AuditEvent.app_session_id == session_id,
                    AuditEvent.decision == "pending",
                    AuditEvent.state_version == old_ver,
                    AuditEvent.id != audit_row.id,
                )
                .values(state_version=new_ver)
                .execution_options(synchronize_session=False)
            )

        audit_row.decision = "executed"
        audit_row.resolved_at = datetime.now(UTC)
        audit_row.result_summary = {"status": "executed", "state_version": session_row.current_version}
        await self.db.commit()
        await self.db.refresh(session_row)
        await self.db.refresh(active_state)

        result["status"] = "executed"
        return session_row, active_state, result

    async def get_audit_events(self, session_id: str) -> list[dict[str, Any]]:
        await self.get_session_state(session_id)
        res = await self.db.execute(
            select(AuditEvent)
            .where(AuditEvent.app_session_id == session_id)
            .order_by(AuditEvent.id)
        )
        return [
            {
                "id": e.id,
                "confirmation_id": str(e.id),
                "session_id": e.app_session_id,
                "conversation_id": e.conversation_id,
                "user_id": e.user_id,
                "event": e.decision,
                "state_version": e.state_version,
                "operation": e.operation_args,
                "result_summary": e.result_summary,
                "timestamp": e.created_at.isoformat() if e.created_at else None,
                "resolved_at": e.resolved_at.isoformat() if e.resolved_at else None,
            }
            for e in res.scalars().all()
        ]

    async def rollback_to_version(
            self,
            session_id: str,
            target_version: int,
            user_id: str,
            expected_version: int | None = None,
            build_ui: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> tuple[AppSession, StateVersion]:
        session, current_state = await self._load_locked_current(session_id)

        if expected_version is not None and session.current_version != expected_version:
            raise StoreConflict("State version changed. Load the current state and retry.")

        v_res = await self.db.execute(
            select(StateVersion).where(
                StateVersion.app_session_id == session_id,
                StateVersion.state_version == target_version,
            )
        )
        target_state = v_res.scalar_one_or_none()
        if target_state is None:
            raise StoreNotFound("State version not found")

        if target_version == session.current_version:
            return session, current_state

        new_version = session.current_version + 1
        restored_payload = dict(target_state.payload)
        restored_ui = (
            build_ui(restored_payload)
            if build_ui is not None
            else dict(target_state.ui_schema)
        )

        new_state = StateVersion(
            app_session_id=session.id,
            state_version=new_version,
            action_name=f"rollback_to_v{target_version}",
            payload=restored_payload,
            ui_schema=restored_ui,
        )
        session.current_version = new_version
        self.db.add(new_state)
        await self.db.commit()
        await self.db.refresh(session)
        await self.db.refresh(new_state)
        return session, new_state