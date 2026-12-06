"""HTTP surface for the shared mini-app runtime."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import CurrentUserDep
from runtime.handoff import HandoffError, SessionNotFound, handoff_session

router = APIRouter(prefix="/api/v1/runtime", tags=["Runtime"])

AppId = Literal["data-explorer", "project-planner", "research-board"]


class HandoffRequest(BaseModel):
    app_id: AppId
    session_id: str = Field(min_length=1, max_length=36)
    version: int | None = Field(default=None, ge=1, le=2 ** 31 - 1)


@router.post("/handoff")
async def create_handoff(
        payload: HandoffRequest,
        current_user: CurrentUserDep,
        db: Annotated[AsyncSession, Depends(get_db)],
):
    try:
        return await handoff_session(
            db=db,
            user=current_user,
            app_id=payload.app_id,
            session_id=payload.session_id,
            version=payload.version,
        )
    except SessionNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except HandoffError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
