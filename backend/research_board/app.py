from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Response
from fastapi import Path as FastApiPath
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from core.security import CurrentUserDep, verify_conversation_access
from research_board.board import InvalidAction, handoff
from research_board.models import (
    APP_VERSION,
    MAX_STATE_VERSION,
    ActionRequest,
    Board,
    Decision,
    FixtureInput,
    Launch,
    StateEnvelope,
)
from research_board.storage import BoardStore, Conflict, NotFound, get_board_store
from research_board.ui import BoardFilter, ui_schema

router = APIRouter(prefix="/api/research-board/sessions", tags=["Research Board"])
FIXTURES = (Path(__file__).resolve().parent.parent.parent / "fixtures" / "research-board").resolve()
HistoricalVersion = Annotated[int | None, Query(ge=1, le=MAX_STATE_VERSION)]
BoardStoreDep = Annotated[BoardStore, Depends(get_board_store)]


class RollbackRequest(BaseModel):
    expected_version: int = Field(ge=1, le=MAX_STATE_VERSION)


def view(state: StateEnvelope, board_filter: BoardFilter = "Все") -> dict:
    return {"state": state.model_dump(mode="json"), "ui_schema": ui_schema(state, board_filter)}


@router.post("", status_code=201)
async def launch(launch_in: Launch, store: BoardStoreDep, current_user: CurrentUserDep):
    if launch_in.conversation_id is not None:
        await verify_conversation_access(launch_in.conversation_id, current_user, store.db)

    if isinstance(launch_in.input, FixtureInput):
        fixture_path = (FIXTURES / f"{launch_in.input.fixture}.json").resolve()
        if fixture_path.parent != FIXTURES or not fixture_path.is_file():
            raise HTTPException(status_code=404, detail="Фикстура не найдена")
        board = Board.model_validate_json(fixture_path.read_bytes())
    else:
        board = launch_in.input.board

    state = await store.create(launch_in.conversation_id, current_user.id, board)
    return view(state)


@router.get("/{session_id}")
async def get_session(
        session_id: str,
        store: BoardStoreDep,
        current_user: CurrentUserDep,
        version: HistoricalVersion = None,
        board_filter: BoardFilter = "Все",
):
    state, conversation_id = await store.get(session_id, version)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return view(state, board_filter)


@router.post("/{session_id}/actions")
async def action(
        response: Response,
        session_id: str,
        action_in: ActionRequest,
        store: BoardStoreDep,
        current_user: CurrentUserDep,
):
    _, conversation_id = await store.get(session_id)
    await verify_conversation_access(conversation_id, current_user, store.db)

    state, confirmation = await store.apply(session_id, current_user.id, action_in)
    result = view(state)
    if confirmation is not None:
        response.status_code = 202
        result["confirmation"] = confirmation
    return result


@router.post("/{session_id}/confirmations/{confirmation_id}")
async def confirm(
        session_id: str,
        confirmation_id: str,
        decision_in: Decision,
        store: BoardStoreDep,
        current_user: CurrentUserDep,
):
    state, conversation_id = await store.get(session_id)
    await verify_conversation_access(conversation_id, current_user, store.db)

    if state.state_version != decision_in.expected_version:
        raise Conflict(
            f"Конфликт версий: ожидалась {decision_in.expected_version}, текущая {state.state_version}"
        )

    state, confirmation = await store.decide(session_id, confirmation_id, decision_in)
    return {**view(state), "confirmation": confirmation}


@router.get("/{session_id}/handoff")
async def get_handoff(
        session_id: str,
        store: BoardStoreDep,
        current_user: CurrentUserDep,
        version: HistoricalVersion = None,
):
    state, conversation_id = await store.get(session_id, version)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return {**handoff(state, conversation_id), "state": state.model_dump(mode="json")}


@router.get("/{session_id}/audit")
async def get_audit(session_id: str, store: BoardStoreDep, current_user: CurrentUserDep):
    _, conversation_id = await store.get(session_id)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return {"events": await store.audit(session_id)}


@router.post("/{session_id}/rollback/{version}")
async def rollback(
        session_id: str,
        version: Annotated[int, FastApiPath(ge=1, le=MAX_STATE_VERSION)],
        rollback_in: RollbackRequest,
        store: BoardStoreDep,
        current_user: CurrentUserDep,
):
    state, conversation_id = await store.get(session_id)
    await verify_conversation_access(conversation_id, current_user, store.db)

    if state.state_version != rollback_in.expected_version:
        raise Conflict(
            f"Конфликт версий: ожидалась {rollback_in.expected_version}, текущая {state.state_version}"
        )

    await store.rollback_to_version(
        session_id=session_id,
        target_version=version,
        user_id=current_user.id,
        expected_version=rollback_in.expected_version,
    )
    new_state, _ = await store.get(session_id, None)
    return view(new_state)


def create_app() -> FastAPI:
    app = FastAPI(title="Research Board API", version=APP_VERSION)
    app.include_router(router)

    @app.exception_handler(NotFound)
    async def not_found_handler(_, exc: NotFound):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(Conflict)
    async def conflict_handler(_, exc: Conflict):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.exception_handler(InvalidAction)
    async def invalid_action_handler(_, exc: InvalidAction):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    return app


app = create_app()
