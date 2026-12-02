from pathlib import Path, PureWindowsPath
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import CurrentUserDep, verify_conversation_access
from explorer.analysis import InvalidConfiguration
from explorer.dataset import InvalidDataset, MAX_BYTES, parse_dataset
from explorer.models import SaveState
from explorer.storage import ExplorerStore
from models.tables import AppSession, Dataset, StateVersion

router = APIRouter(prefix="/api/data-explorer/sessions", tags=["Data Explorer"])
FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "data-explorer"
HistoricalVersion = Annotated[int | None, Query(ge=1, le=2**31 - 1)]


def get_explorer_store(db: Annotated[AsyncSession, Depends(get_db)]) -> ExplorerStore:
    return ExplorerStore(db)


StoreDep = Annotated[ExplorerStore, Depends(get_explorer_store)]


def envelope(session: AppSession, state: StateVersion, dataset: Dataset) -> dict:
    return {
        "session_id": session.id,
        "conversation_id": session.conversation_id,
        "app_id": session.app_id,
        "app_version": session.app_version,
        "state_schema_version": session.state_schema_version,
        "state_version": state.state_version,
        "updated_at": state.created_at.isoformat(),
        "payload": {
            "dataset": {
                "dataset_id": dataset.id,
                "filename": dataset.filename,
                "sha256": dataset.sha256,
                "algorithm_version": session.algorithm_version,
            },
            **state.payload,
        },
    }


def view(session: AppSession, state: StateVersion, dataset: Dataset) -> dict:
    return {
        "state": envelope(session, state, dataset),
        "data": {key: dataset.parsed_dataset[key] for key in ("columns", "rows")},
        "ui_schema": state.ui_schema,
    }


async def load_owned(store: ExplorerStore, user, session_id: str, version: int | None):
    session, state = await store.get_session_state(session_id, version)
    await verify_conversation_access(session.conversation_id, user, store.db)
    return session, state, await store.dataset_for(session)


@router.post("", status_code=201)
async def create(
    request: Request,
    store: StoreDep,
    user: CurrentUserDep,
    filename: Annotated[str | None, Query(min_length=1, max_length=255)] = None,
    conversation_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
    fixture: Literal["sales.csv", "sales.json"] | None = None,
):
    if (filename is None) == (fixture is None):
        raise HTTPException(422, "Передайте файл с filename или выберите fixture")
    if conversation_id is not None:
        await verify_conversation_access(conversation_id, user, store.db)

    content = bytearray()
    async for chunk in request.stream():
        if fixture is not None and chunk:
            raise HTTPException(422, "Для fixture тело запроса должно быть пустым")
        if len(content) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Размер файла превышает 1 000 000 байт")
        content.extend(chunk)
    if fixture is not None:
        filename = fixture
        raw = (FIXTURES / fixture).read_bytes()
    else:
        raw = bytes(content)

    filename = PureWindowsPath(filename).name
    if "\x00" in filename:
        raise HTTPException(422, "Некорректное имя файла")
    try:
        parsed = parse_dataset(filename, raw)
        return view(*await store.create(user.id, conversation_id, filename, raw, parsed))
    except (InvalidDataset, InvalidConfiguration) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{session_id}")
async def get(session_id: str, store: StoreDep, user: CurrentUserDep, version: HistoricalVersion = None):
    return view(*await load_owned(store, user, session_id, version))


@router.put("/{session_id}")
async def save(session_id: str, update: SaveState, store: StoreDep, user: CurrentUserDep):
    session, _, dataset = await load_owned(store, user, session_id, None)
    try:
        session, state = await store.save(session, dataset, user.id, update)
    except InvalidConfiguration as exc:
        raise HTTPException(422, str(exc)) from exc
    return view(session, state, dataset)


@router.get("/{session_id}/handoff")
async def handoff(session_id: str, store: StoreDep, user: CurrentUserDep, version: HistoricalVersion = None):
    return envelope(*await load_owned(store, user, session_id, version))
