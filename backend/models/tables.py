import uuid
from datetime import datetime
from sqlalchemy import (Boolean, DateTime,
                        Float, ForeignKey,
                        Integer, JSON, LargeBinary,
                        String, Text,
                        UniqueConstraint, func)

from sqlalchemy.orm import Mapped, mapped_column, relationship

from core.database import Base


class User(Base):
    """Пользователи платформы (студенты, исследователи, администраторы)."""
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(128), nullable=False)
    role: Mapped[str] = mapped_column(String(32), default="student")  # "student" | "reviewer" | "admin"
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)  # опционально для входа по паролю
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    conversations: Mapped[list["Conversation"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class Conversation(Base):
    __tablename__ = "conversations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), default="Новая сессия")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    user: Mapped["User"] = relationship(back_populates="conversations")
    messages: Mapped[list["Message"]] = relationship(back_populates="conversation", cascade="all, delete-orphan", passive_deletes=True)
    app_sessions: Mapped[list["AppSession"]] = relationship(back_populates="conversation", cascade="all, delete-orphan", passive_deletes=True)


class Dataset(Base):
    """Метаданные и содержимое неизменяемого файла."""
    __tablename__ = "datasets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    file_ext: Mapped[str] = mapped_column(String(16), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False, index=True)

    s3_bucket: Mapped[str | None] = mapped_column(String(128), nullable=True)
    s3_key: Mapped[str | None] = mapped_column(String(512), nullable=True)
    original_bytes: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True, deferred=True)
    parsed_dataset: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Message(Base):
    """Сообщения пользователя, карточки запуска и итоги (handoff) mini-app."""
    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)

    dataset_id: Mapped[str | None] = mapped_column(ForeignKey("datasets.id", ondelete="SET NULL"), nullable=True)
    app_session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    state_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    handoff_payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Структурированный результат ответа агента нужен истории, чтобы
    # восстановить карточку с ожидающими подтверждениями.
    agent_payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    conversation: Mapped["Conversation"] = relationship(back_populates="messages")
    route_trace: Mapped["RouteTrace | None"] = relationship(back_populates="message", uselist=False,
                                                            cascade="all, delete-orphan", passive_deletes=True)


class AppManifest(Base):
    """Registry манифестов приложений."""
    __tablename__ = "app_manifests"
    __table_args__ = (UniqueConstraint("app_id", "app_version", name="uq_manifest_app_version"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    app_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    app_version: Mapped[str] = mapped_column(String(32), nullable=False)
    state_schema_version: Mapped[str] = mapped_column(String(32), nullable=False)
    algorithm_version: Mapped[str] = mapped_column(String(32), default="1.0.0")
    title: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)

    intents: Mapped[list] = mapped_column(JSON, default=list)
    allowed_actions: Mapped[list] = mapped_column(JSON, default=list)
    critical_actions: Mapped[list] = mapped_column(JSON, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AppSession(Base):
    """Сессия запущенного mini-app в рамках диалога."""
    __tablename__ = "app_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    dataset_id: Mapped[str | None] = mapped_column(ForeignKey("datasets.id", ondelete="SET NULL"), nullable=True)

    app_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    app_version: Mapped[str] = mapped_column(String(32), nullable=False)
    state_schema_version: Mapped[str] = mapped_column(String(32), nullable=False)
    algorithm_version: Mapped[str] = mapped_column(String(32), default="1.0.0")
    current_version: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(32), default="active")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    conversation: Mapped["Conversation"] = relationship(back_populates="app_sessions")
    states: Mapped[list["StateVersion"]] = relationship(
        back_populates="app_session", cascade="all, delete-orphan", order_by="StateVersion.state_version"
    )


class StateVersion(Base):
    """Неизменяемые версии состояния mini-app."""
    __tablename__ = "state_versions"
    __table_args__ = (UniqueConstraint("app_session_id", "state_version", name="uq_app_session_state_ver"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    app_session_id: Mapped[str] = mapped_column(ForeignKey("app_sessions.id", ondelete="CASCADE"), index=True)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False)
    action_name: Mapped[str] = mapped_column(String(64), default="init")

    ui_schema: Mapped[dict] = mapped_column(JSON, nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    app_session: Mapped["AppSession"] = relationship(back_populates="states")


class RouteTrace(Base):
    """Журнал маршрутизации e5-small ONNX для панели Inspect."""
    __tablename__ = "route_traces"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id", ondelete="CASCADE"), unique=True)
    model_version: Mapped[str] = mapped_column(String(64), default="e5-small-attn-int8-v1")
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    selected_app: Mapped[str | None] = mapped_column(String(64), nullable=True)
    candidates: Mapped[list] = mapped_column(JSON, default=list)
    confidence: Mapped[float] = mapped_column(Float, nullable=False)
    scores: Mapped[dict] = mapped_column(JSON, nullable=False)
    reason: Mapped[str] = mapped_column(String(128), nullable=False)
    latency_ms: Mapped[float] = mapped_column(Float, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    message: Mapped["Message"] = relationship(back_populates="route_trace")


class LlmConnection(Base):
    """Пользовательское подключение к OpenAI-совместимому LLM-провайдеру."""

    __tablename__ = "llm_connections"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    model: Mapped[str] = mapped_column(String(256), nullable=False)
    api_key_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    temperature: Mapped[float | None] = mapped_column(Float, nullable=True)
    max_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    extra_body: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class UserLlmPreference(Base):
    """Выбранная пользователем активная модель (NULL — модель студии)."""

    __tablename__ = "user_llm_preferences"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    connection_id: Mapped[str | None] = mapped_column(
        ForeignKey("llm_connections.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class AuditEvent(Base):
    """Confirmation Gate и журнал аудита критических операций."""
    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    app_session_id: Mapped[str] = mapped_column(ForeignKey("app_sessions.id", ondelete="CASCADE"), index=True)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False)

    operation_type: Mapped[str] = mapped_column(String(64), nullable=False)
    decision: Mapped[str] = mapped_column(String(32), default="pending", index=True)
    operation_args: Mapped[dict] = mapped_column(JSON, default=dict)
    result_summary: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
