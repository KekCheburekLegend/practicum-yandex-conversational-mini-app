import secrets
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.security import (
    CurrentUserDep,
    clear_auth_cookie,
    create_access_token,
    hash_password,
    set_auth_cookie,
    verify_password,
)
from models.tables import User

router = APIRouter(prefix="/api/v1/auth", tags=["Auth"])


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    display_name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=6, max_length=128)


class LoginRequest(BaseModel):
    username: str
    password: str


class AuthResponse(BaseModel):
    status: str = "authenticated"
    user: dict


def _issue_cookie_response(response: Response, user: User) -> AuthResponse:
    token = create_access_token(user)
    set_auth_cookie(response, token)
    return AuthResponse(
        user={
            "id": user.id,
            "username": user.username,
            "display_name": user.display_name,
            "role": user.role,
        }
    )


@router.post("/guest", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def create_guest_session(response: Response, db: AsyncSession = Depends(get_db)):
    suffix = secrets.token_hex(4)
    guest = User(
        username=f"guest_{suffix}",
        display_name=f"Гость #{suffix.upper()}",
        role="student",
    )
    db.add(guest)
    await db.commit()
    await db.refresh(guest)
    return _issue_cookie_response(response, guest)


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def register(payload: RegisterRequest, response: Response, db: AsyncSession = Depends(get_db)):
    exists = await db.execute(select(User).where(User.username == payload.username))
    if exists.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Имя пользователя уже занято")

    user = User(
        username=payload.username,
        display_name=payload.display_name,
        password_hash=hash_password(payload.password),
        role="student",
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return _issue_cookie_response(response, user)


@router.post("/login", response_model=AuthResponse)
async def login(payload: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(User).where(User.username == payload.username, User.is_active.is_(True)))
    user = res.scalar_one_or_none()
    if not user or not user.password_hash or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Неверный логин или пароль")
    return _issue_cookie_response(response, user)


@router.post("/logout")
async def logout(response: Response):
    clear_auth_cookie(response)
    return {"status": "logged_out"}


@router.get("/me")
async def get_me(current_user: CurrentUserDep):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "display_name": current_user.display_name,
        "role": current_user.role,
    }
