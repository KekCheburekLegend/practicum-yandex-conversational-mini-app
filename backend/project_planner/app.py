from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Response
from fastapi import Path as FastApiPath
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from core.security import CurrentUserDep, ensure_conversation_access, verify_conversation_access
from project_planner.model import (
    APP_VERSION,
    MAX_STATE_VERSION,
    ActionRequest,
    Decision,
    FixtureInput,
    Launch,
    Plan,
    StateEnvelope,
)
from project_planner.planner import InvalidAction, handoff
from project_planner.storage import Conflict, NotFound, PlanStore, get_plan_store
from project_planner.ui import PlanFilter, ui_schema

router = APIRouter(prefix="/api/project-planner/sessions", tags=["Project Planner"])
FIXTURES = (Path(__file__).resolve().parent.parent.parent / "fixtures" / "project-planner").resolve()
HistoricalVersion = Annotated[int | None, Query(ge=1, le=MAX_STATE_VERSION)]
PlannerStoreDep = Annotated[PlanStore, Depends(get_plan_store)]


class RollbackRequest(BaseModel):
    expected_version: int = Field(ge=1, le=MAX_STATE_VERSION)


def view(state: StateEnvelope, plan_filter: PlanFilter = "Все") -> dict:
    return {"state": state.model_dump(mode="json"), "ui_schema": ui_schema(state, plan_filter)}


@router.post("", status_code=201)
async def launch(launch_in: Launch, store: PlannerStoreDep, current_user: CurrentUserDep):
    if launch_in.conversation_id is not None:
        await ensure_conversation_access(launch_in.conversation_id, current_user, store.db)

    if isinstance(launch_in.input, FixtureInput):
        fixture_path = (FIXTURES / f"{launch_in.input.fixture}.json").resolve()
        if fixture_path.parent != FIXTURES or not fixture_path.is_file():
            raise HTTPException(status_code=404, detail="Фикстура не найдена")
        plan = Plan.model_validate_json(fixture_path.read_bytes())
    else:
        plan = launch_in.input.plan

    state = await store.create(launch_in.conversation_id, current_user.id, plan)
    return view(state)


@router.get("/{session_id}")
async def get_session(
        session_id: str,
        store: PlannerStoreDep,
        current_user: CurrentUserDep,
        version: HistoricalVersion = None,
        plan_filter: PlanFilter = "Все",
):
    state, conversation_id = await store.get(session_id, version)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return view(state, plan_filter)


@router.post("/{session_id}/actions")
async def action(
        response: Response,
        session_id: str,
        action_in: ActionRequest,
        store: PlannerStoreDep,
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
        store: PlannerStoreDep,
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
        store: PlannerStoreDep,
        current_user: CurrentUserDep,
        version: HistoricalVersion = None,
):
    state, conversation_id = await store.get(session_id, version)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return {**handoff(state, conversation_id), "state": state.model_dump(mode="json")}


@router.get("/{session_id}/audit")
async def get_audit(session_id: str, store: PlannerStoreDep, current_user: CurrentUserDep):
    _, conversation_id = await store.get(session_id)
    await verify_conversation_access(conversation_id, current_user, store.db)
    return {"events": await store.audit(session_id)}


@router.post("/{session_id}/rollback/{version}")
async def rollback(
        session_id: str,
        version: Annotated[int, FastApiPath(ge=1, le=MAX_STATE_VERSION)],
        rollback_in: RollbackRequest,
        store: PlannerStoreDep,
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
    app = FastAPI(title="Project Planner API", version=APP_VERSION)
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
