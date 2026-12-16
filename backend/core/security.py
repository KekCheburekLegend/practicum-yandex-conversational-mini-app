import hashlib
import hmac
import os
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import Cookie, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AsyncSessionLocal
from models.tables import Conversation, User

JWT_SECRET = os.getenv("JWT_SECRET", "change-me-in-production-super-secret-key")
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = int(os.getenv("JWT_EXPIRE_MINUTES", "10080"))  # 7 дней
COOKIE_NAME = "studio_access_token"
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"  # true для HTTPS в проде


bearer_scheme = HTTPBearer(auto_error=False)


def forward_auth_headers(request: Request) -> dict[str, str]:
    """Пробрасывает авторизацию во внутренний ASGI-вызов.

    Пользователь может прийти как с Bearer-токеном, так и с HttpOnly cookie,
    поэтому недостаточно копировать только ``authorization``.
    """

    headers: dict[str, str] = {}
    for name in ("authorization", "cookie"):
        if value := request.headers.get(name):
            headers[name] = value
    return headers


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, expected_hex = stored_hash.split("$", 1)
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return hmac.compare_digest(dk.hex(), expected_hex)


def create_access_token(user: User) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": user.id,
        "username": user.username,
        "role": user.role,
        "iat": now,
        "exp": now + timedelta(minutes=JWT_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def set_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=JWT_EXPIRE_MINUTES * 60,
        httponly=True,       # Защита от XSS: недоступно из document.cookie в JS
        samesite="lax",      # Защита от CSRF при переходах со сторонних сайтов
        secure=COOKIE_SECURE,
        path="/",
    )


def clear_auth_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_NAME, path="/", samesite="lax")


def decode_access_token(token: str) -> dict:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Срок действия сессии истёк",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Недействительный токен авторизации",
        ) from exc


async def get_current_user(
    cookie_token: str | None = Cookie(default=None, alias=COOKIE_NAME),
    bearer_creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> User:
    """Извлекает пользователя из HttpOnly cookie (или из Bearer-заголовка для Swagger/тестов).

    Сессия БД здесь короткая и закрывается до вызова обработчика: иначе
    соединение остаётся в транзакции на всё время запроса, а долгий вызов ИИ
    или загрузка файла провоцируют ``idle_in_transaction_session_timeout`` и
    500 при закрытии сессии.
    """
    raw_token = cookie_token or (bearer_creds.credentials if bearer_creds else None)
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Требуется авторизация",
        )

    payload = decode_access_token(raw_token)
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Некорректный токен")

    async with AsyncSessionLocal() as db:
        res = await db.execute(select(User).where(User.id == user_id, User.is_active.is_(True)))
        user = res.scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Пользователь не найден или деактивирован",
        )
    return user


async def verify_conversation_access(conversation_id: str, user: User, db: AsyncSession) -> Conversation:
    res = await db.execute(select(Conversation).where(Conversation.id == conversation_id))
    conv = res.scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Диалог не найден")
    if conv.user_id != user.id and user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Доступ к чужому диалогу запрещён")
    return conv


async def ensure_conversation_access(conversation_id: str, user: User, db: AsyncSession) -> Conversation:
    """Return a conversation, creating it for a client-generated UUID.

    The Chat Shell may open a mini-app before the first chat message exists.
    In that case the client already has a local ``crypto.randomUUID()`` value;
    the launch endpoint can turn it into a real conversation owned by the user.
    Existing conversations keep the normal ownership check.
    """

    res = await db.execute(select(Conversation).where(Conversation.id == conversation_id))
    conv = res.scalar_one_or_none()
    if conv is None:
        try:
            UUID(conversation_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Некорректный идентификатор диалога",
            ) from exc
        conv = Conversation(id=conversation_id, user_id=user.id, title="Новый диалог")
        db.add(conv)
        await db.commit()
        await db.refresh(conv)
        return conv
    if conv.user_id != user.id and user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Доступ к чужому диалогу запрещён")
    return conv


CurrentUserDep = Annotated[User, Depends(get_current_user)]
