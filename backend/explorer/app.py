from pathlib import Path, PureWindowsPath
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fastapi import Path as FastApiPath
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.base_storage import StoreConflict, StoreNotFound
from core.database import get_db
from core.security import CurrentUserDep, ensure_conversation_access, verify_conversation_access
from explorer.analysis import InvalidConfiguration
from explorer.dataset import InvalidDataset, MAX_BYTES, parse_dataset
from explorer.models import Configuration, SaveState
from explorer.storage import ExplorerStore
from explorer.ui import make_ui_schema
from models.tables import AppSession, Dataset, StateVersion
from services.storage_s3 import S3Dep

router = APIRouter(prefix="/api/data-explorer/sessions", tags=["Data Explorer"])
FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "data-explorer"
HistoricalVersion = Annotated[int | None, Query(ge=1, le=2 ** 31 - 1)]

ALLOWED_EXTENSIONS = {".csv", ".json"}
MAX_FILENAME_CHARS = 255
ALLOWED_CONTENT_TYPES = {
    "",
    "text/csv",
    "application/csv",
    "application/json",
    "text/json",
    "text/plain",
    "application/vnd.ms-excel",
    "application/octet-stream",
}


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
                "s3_key": dataset.s3_key,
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


def _validate_filename(filename: str | None) -> tuple[str, str]:
    if not filename:
        raise HTTPException(422, "Не передано имя файла")

    safe_name = PureWindowsPath(filename).name
    if not safe_name or "\x00" in safe_name or len(safe_name) > MAX_FILENAME_CHARS:
        raise HTTPException(422, "Некорректное имя файла")

    ext = PureWindowsPath(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(415, f"Неподдерживаемый тип файла '{ext}'. Разрешены только: .csv, .json")

    return safe_name, ext


def _validate_upload_bytes(raw: bytes) -> None:
    if not raw:
        raise HTTPException(422, "Загруженный файл пуст")
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, f"Размер файла превышает {MAX_BYTES} байт")


async def _read_and_validate_upload(upload: UploadFile) -> tuple[str, str, bytes]:
    safe_name, ext = _validate_filename(upload.filename)

    mime = (upload.content_type or "").split(";")[0].strip().lower()
    if mime not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(415, f"Неподдерживаемый Content-Type: '{mime}'")

    raw = await upload.read(MAX_BYTES + 1)
    _validate_upload_bytes(raw)

    return safe_name, ext, raw


async def _cleanup_unreferenced_s3(db: AsyncSession, s3: S3Dep, s3_key: str) -> None:
    ref_count = await db.scalar(
        select(func.count()).select_from(Dataset).where(Dataset.s3_key == s3_key)
    )
    if ref_count == 0:
        await s3.delete_file(s3_key)


@router.post("", status_code=201)
async def create(
        request: Request,
        store: StoreDep,
        user: CurrentUserDep,
        s3: S3Dep,
        file: Annotated[UploadFile | None, File(description="Файл данных CSV или JSON")] = None,
        filename: Annotated[str | None, Query(min_length=1, max_length=MAX_FILENAME_CHARS)] = None,
        conversation_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
        fixture: Literal["sales.csv", "sales.json"] | None = None,
):
    sources = sum(source is not None for source in (file, filename, fixture))
    if sources == 0:
        raise HTTPException(422, "Передайте файл, filename или fixture")
    if sources > 1:
        raise HTTPException(422, "Передайте только один источник данных: file, filename или fixture")

    if conversation_id is not None:
        await ensure_conversation_access(conversation_id, user, store.db)

    if file is not None:
        # Current multipart contract: POST with a `file` form field.
        safe_name, ext, raw = await _read_and_validate_upload(file)
    elif filename is not None:
        # Backward-compatible raw-body contract: POST body plus ?filename=....
        safe_name, ext = _validate_filename(filename)
        raw = await request.body()
        _validate_upload_bytes(raw)
    else:
        assert fixture is not None
        # Starlette may already have consumed the stream while parsing the
        # optional multipart form. For a fixture only the declared body length
        # matters, and it must be zero.
        content_length = request.headers.get("content-length")
        try:
            body_length = int(content_length) if content_length else 0
        except ValueError as exc:
            raise HTTPException(422, "Некорректный Content-Length") from exc
        if body_length > 0:
            raise HTTPException(422, "Для fixture тело запроса должно быть пустым")
        safe_name, ext = _validate_filename(fixture)
        raw = (FIXTURES / fixture).read_bytes()
        _validate_upload_bytes(raw)

    try:
        parsed = parse_dataset(safe_name, raw)
    except (InvalidDataset, InvalidConfiguration) as exc:
        raise HTTPException(422, str(exc)) from exc

    content_type = "text/csv" if ext == ".csv" else "application/json"
    s3_bucket, s3_key, s3_created = await s3.upload_bytes(
        object_key=f"datasets/{parsed['sha256']}{ext}",
        data=raw,
        content_type=content_type,
    )

    try:
        session, state, dataset = await store.create(
            user.id,
            conversation_id,
            safe_name,
            raw,
            parsed,
            s3_bucket=s3_bucket,
            s3_key=s3_key,
        )
    except (InvalidDataset, InvalidConfiguration) as exc:
        if s3_created:
            await _cleanup_unreferenced_s3(store.db, s3, s3_key)
        raise HTTPException(422, str(exc)) from exc
    except Exception:
        if s3_created:
            await _cleanup_unreferenced_s3(store.db, s3, s3_key)
        raise

    # The store commits before returning; a rendering error must not delete a
    # committed dataset or an S3 object shared by another session.
    return view(session, state, dataset)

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
    # ИСПРАВЛЕНО: StoreConflict → 409 вместо 500.
    except StoreConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    return view(session, state, dataset)


class CriticalActionRequest(BaseModel):
    expected_version: int = Field(ge=1)
    action: Literal["reset_configuration", "export"]


class DecisionRequest(BaseModel):
    decision: Literal["approve", "reject"]
    # ИСПРАВЛЕНО: клиент передаёт ожидаемую версию, конфликт ловится до decide.
    expected_version: int = Field(ge=1)


class RollbackRequest(BaseModel):
    expected_version: int = Field(ge=1)


@router.post("/{session_id}/actions")
async def request_action(
        response: Response,
        session_id: str,
        action_in: CriticalActionRequest,
        store: StoreDep,
        user: CurrentUserDep,
):
    session, _, dataset = await load_owned(store, user, session_id, None)
    try:
        session, state, confirmation = await store.request_critical_action(
            session=session,
            user_id=user.id,
            expected_version=action_in.expected_version,
            action_name=action_in.action,
        )
    except StoreConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    result = view(session, state, dataset)
    if confirmation is not None:
        response.status_code = 202
        result["confirmation"] = confirmation
    return result


@router.post("/{session_id}/confirmations/{confirmation_id}")
async def confirm(
        session_id: str,
        confirmation_id: str,
        decision_in: DecisionRequest,
        store: StoreDep,
        user: CurrentUserDep,
):
    session, current_state, dataset = await load_owned(store, user, session_id, None)
    # ИСПРАВЛЕНО: явная проверка версии до decide.
    if current_state.state_version != decision_in.expected_version:
        raise HTTPException(
            status_code=409,
            detail=f"Конфликт версий: ожидалась {decision_in.expected_version}, текущая {current_state.state_version}",
        )

    try:
        session, state, confirmation = await store.decide(
            session=session,
            dataset=dataset,
            confirmation_id=confirmation_id,
            approved=(decision_in.decision == "approve"),
        )
    except StoreConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except StoreNotFound as exc:
        raise HTTPException(404, str(exc)) from exc

    # Перезагружаем датасет по актуальной сессии — защита на будущее.
    dataset_row = await store.dataset_for(session)
    return {**view(session, state, dataset_row), "confirmation": confirmation}


@router.get("/{session_id}/handoff")
async def handoff(session_id: str, store: StoreDep, user: CurrentUserDep, version: HistoricalVersion = None):
    return envelope(*await load_owned(store, user, session_id, version))


@router.get("/{session_id}/audit")
async def get_audit(session_id: str, store: StoreDep, user: CurrentUserDep):
    session, _ = await store.get_session_state(session_id)
    await verify_conversation_access(session.conversation_id, user, store.db)
    return {"events": await store.get_audit_events(session_id)}


# ИСПРАВЛЕНО: добавлен rollback-эндпоинт (был только в planner/board).
@router.post("/{session_id}/rollback/{version}")
async def rollback(
        session_id: str,
        version: Annotated[int, FastApiPath(ge=1, le=2 ** 31 - 1)],
        rollback_in: RollbackRequest,
        store: StoreDep,
        user: CurrentUserDep,
):
    session, current_state, dataset = await load_owned(store, user, session_id, None)
    if current_state.state_version != rollback_in.expected_version:
        raise HTTPException(
            status_code=409,
            detail=f"Конфликт версий: ожидалась {rollback_in.expected_version}, текущая {current_state.state_version}",
        )

    parsed = dataset.parsed_dataset
    try:
        session_row, state_row = await store.rollback_to_version(
            session_id=session.id,
            target_version=version,
            user_id=user.id,
            expected_version=rollback_in.expected_version,
            build_ui=lambda payload: make_ui_schema(
                parsed,
                Configuration.model_validate(payload["configuration"]),
                payload["aggregates"],
            ),
        )
    except StoreConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except StoreNotFound as exc:
        raise HTTPException(404, str(exc)) from exc

    return view(session_row, state_row, dataset)