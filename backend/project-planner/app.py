from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Query, Response
from fastapi.responses import JSONResponse

from core.security import CurrentUserDep
from .model import (
    APP_VERSION,
    MAX_STATE_VERSION,
    ActionRequest,
    Decision,
    FixtureInput,
    Launch,
    Plan,
    StateEnvelope,
)
from .planner import InvalidAction, handoff
from .storage import Conflict, NotFound, PlanStore, get_plan_store
from .ui import PlanFilter, ui_schema

router = APIRouter(prefix="/api/project-planner/sessions", tags=["Project Planner"])
FIXTURES = Path(__file__).resolve().parent.parent.parent / "fixtures" / "project-planner"
HistoricalVersion = Annotated[int | None, Query(ge=1, le=MAX_STATE_VERSION)]
PlannerStoreDep = Annotated[PlanStore, Depends(get_plan_store)]


def view(state: StateEnvelope, plan_filter: PlanFilter = "Все") -> dict:
    return {"state": state.model_dump(mode="json"), "ui_schema": ui_schema(state, plan_filter)}


@router.post("", status_code=201)
async def launch(launch_in: Launch, store: PlannerStoreDep, current_user: CurrentUserDep):
    if isinstance(launch_in.input, FixtureInput):
        plan = Plan.model_validate_json((FIXTURES / f"{launch_in.input.fixture}.json").read_bytes())
    else:
        plan = launch_in.input.plan
    state = await store.create(launch_in.conversation_id, current_user.id, plan)
    return view(state)


@router.get("/{session_id}")
async def get_session(
    session_id: str,
    store: PlannerStoreDep,
    version: HistoricalVersion = None,
    plan_filter: PlanFilter = "Все",
):
    state, _ = await store.get(session_id, version)
    return view(state, plan_filter)


@router.post("/{session_id}/actions")
async def action(
    response: Response,
    session_id: str,
    action_in: ActionRequest,
    store: PlannerStoreDep,
    current_user: CurrentUserDep,
):
    state, confirmation = await store.apply(session_id, current_user.id, action_in)
    result = view(state)
    if confirmation is not None:
        response.status_code = 202
        result["confirmation"] = confirmation
    return result


@router.post("/{session_id}/confirmations/{confirmation_id}")
async def confirm(session_id: str, confirmation_id: str, decision_in: Decision, store: PlannerStoreDep):
    state, confirmation = await store.decide(session_id, confirmation_id, decision_in)
    return {**view(state), "confirmation": confirmation}


@router.get("/{session_id}/handoff")
async def get_handoff(session_id: str, store: PlannerStoreDep, version: HistoricalVersion = None):
    state, conversation_id = await store.get(session_id, version)
    return {"state": state.model_dump(mode="json"), **handoff(state, conversation_id)}


@router.get("/{session_id}/audit")
async def get_audit(session_id: str, store: PlannerStoreDep):
    return {"events": await store.audit(session_id)}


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
