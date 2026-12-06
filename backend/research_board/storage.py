from datetime import UTC, datetime
from typing import Any

from fastapi import Depends
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.base_storage import BaseAppStore, StoreConflict, StoreNotFound
from core.database import get_db
from models.tables import AppSession, StateVersion
from research_board.board import InvalidAction, apply_operation
from research_board.models import (
    APP_ID,
    APP_VERSION,
    STATE_SCHEMA_VERSION,
    ActionRequest,
    Board,
    Decision,
    Operation,
    StateEnvelope,
)
from research_board.ui import ui_schema

operation_adapter = TypeAdapter(Operation)
NotFound = StoreNotFound
Conflict = StoreConflict


class BoardStore(BaseAppStore):
    app_id = APP_ID
    app_version = APP_VERSION
    state_schema_version = STATE_SCHEMA_VERSION
    critical_actions = frozenset({"delete_claim", "bulk_delete_links", "export"})

    def _to_envelope(self, session_row: AppSession, state_row: StateVersion) -> StateEnvelope:
        return StateEnvelope(
            session_id=session_row.id,
            app_id=APP_ID,
            app_version=session_row.app_version,
            state_schema_version=session_row.state_schema_version,
            state_version=state_row.state_version,
            payload=Board.model_validate(state_row.payload),
            updated_at=state_row.created_at or datetime.now(UTC),
        )

    def build_ui(self, payload: dict[str, Any]) -> dict[str, Any]:
        dummy_env = StateEnvelope(
            session_id="preview",
            state_version=1,
            payload=Board.model_validate(payload),
            updated_at=datetime.now(UTC),
        )
        return ui_schema(dummy_env, "Все")

    async def create(self, conversation_id: str, user_id: str, board: Board) -> StateEnvelope:
        session_row, state_row = await self.create_session(
            conversation_id=conversation_id,
            user_id=user_id,
            initial_payload=board.model_dump(mode="json"),
            title=board.title,
        )
        return self._to_envelope(session_row, state_row)

    async def get(self, session_id: str, version: int | None = None) -> tuple[StateEnvelope, str]:
        session_row, state_row = await self.get_session_state(session_id, version)
        return self._to_envelope(session_row, state_row), session_row.conversation_id

    async def apply(
            self, session_id: str, user_id: str, request: ActionRequest
    ) -> tuple[StateEnvelope, dict | None]:
        op = request.operation

        def compute_next(current_payload: dict[str, Any]) -> dict[str, Any]:
            if op.action == "export":
                return current_payload
            try:
                updated = apply_operation(Plan.model_validate(current_payload), op)
                return updated.model_dump(mode="json")
            except ValidationError as exc:
                # ИСПРАВЛЕНО: errors() возвращает список, а не dict.
                raise InvalidAction(
                    exc.errors(include_input=False, include_url=False)[0]["msg"]
                ) from exc

        session_row, state_row, confirmation = await self.commit_action(
            session_id=session_id,
            user_id=user_id,
            expected_version=request.expected_version,
            action_name=op.action,
            operation_dump=op.model_dump(mode="json"),
            compute_next_payload=compute_next,
        )
        return self._to_envelope(session_row, state_row), confirmation

    async def decide(self, session_id: str, confirmation_id: str, request: Decision) -> tuple[StateEnvelope, dict]:
        def apply_approved(current_payload: dict[str, Any], op_args: dict[str, Any]):
            op = operation_adapter.validate_python(op_args)
            if op.action == "export":
                env = StateEnvelope(
                    session_id=session_id,
                    state_version=1,
                    payload=Board.model_validate(current_payload),
                    updated_at=datetime.now(UTC),
                )
                return current_payload, {"export": env.model_dump(mode="json")}
            updated = apply_operation(Board.model_validate(current_payload), op)
            return updated.model_dump(mode="json"), None

        session_row, state_row, result = await self.resolve_confirmation(
            session_id=session_id,
            confirmation_id=confirmation_id,
            approved=(request.decision == "approve"),
            apply_approved_operation=apply_approved,
        )
        return self._to_envelope(session_row, state_row), result

    async def audit(self, session_id: str) -> list[dict]:
        return await self.get_audit_events(session_id)


def get_board_store(db: AsyncSession = Depends(get_db)) -> BoardStore:
    return BoardStore(db)
