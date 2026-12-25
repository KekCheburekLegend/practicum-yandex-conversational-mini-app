"""Хелперы для сохраняемого в истории структурированного результата ИИ-агента.

У сообщения ассистента есть краткий текстовый итог (``content``) и исходный
payload совместной работы (``agent_payload``), чтобы после перезагрузки чат
мог восстановить карточку агента вместе с кнопками подтверждения.

Ожидающие подтверждения хранятся в общем журнале аудита, поэтому их статус
меняется вне строки сообщения: пользователь может подтвердить операцию в чате,
в диалоге mini-app или сессия просто уйдёт вперёд. ``reconcile_agent_payload``
применяет эти решения при чтении истории так же, как живая карточка после
запроса подтверждения.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

REJECTED_BY_USER_ERROR = "Отклонено пользователем"
STALE_CONFIRMATION_ERROR = (
    "Операция устарела: состояние сессии изменилось после запроса."
)


def collaboration_summary(agent: dict) -> str:
    """Краткий итог хода совместной работы для истории чата."""

    lines = [(agent.get("reply_text") or "").strip()]
    applied = len(agent.get("applied_operations") or [])
    pending = len(agent.get("pending_confirmations") or [])
    rejected = len(agent.get("rejected_operations") or [])
    if applied:
        lines.append(f"Применено операций: {applied}.")
    if pending:
        lines.append(f"Ждут подтверждения: {pending}.")
    if rejected:
        lines.append(f"Отклонено: {rejected}.")
    return "\n\n".join(line for line in lines if line).strip() or "Агент не вернул текст."


def reconcile_agent_payload(
    agent: dict | None,
    *,
    session_version: int | None,
    audits: Mapping[str, dict[str, Any]],
) -> dict | None:
    """Переносит решённые подтверждения в применённые или отклонённые операции.

    ``audits`` сопоставляет строковые id подтверждений с
    ``{"decision", "state_version"}`` для сессии этого сообщения. Ожидающее
    подтверждение, чья версия аудита отличается от текущей версии сессии,
    уже нельзя одобрить: confirmation gate вернёт ``409`` и пометит его
    ``stale``. Помечаем его устаревшим сразу, чтобы не показывать заведомо
    нерабочую кнопку.
    """

    if not isinstance(agent, dict):
        return agent
    pending = agent.get("pending_confirmations") or []
    if not pending:
        return agent

    applied = list(agent.get("applied_operations") or [])
    rejected = list(agent.get("rejected_operations") or [])
    still_pending: list[dict] = []

    for item in pending:
        if not isinstance(item, dict):
            still_pending.append(item)
            continue
        confirmation_id = item.get("confirmation_id")
        audit = audits.get(str(confirmation_id)) if confirmation_id is not None else None
        status = audit.get("decision") if audit is not None else None
        if (
            status == "pending"
            and session_version is not None
            and audit is not None
            and audit.get("state_version") != session_version
        ):
            status = "stale"

        base: dict[str, Any] = {"operation": item.get("operation")}
        if item.get("rationale") is not None:
            base["rationale"] = item.get("rationale")

        if status == "executed":
            applied.append(base)
        elif status == "rejected":
            rejected.append({**base, "error": REJECTED_BY_USER_ERROR})
        elif status == "stale":
            rejected.append({**base, "error": STALE_CONFIRMATION_ERROR})
        else:
            still_pending.append(
                {**item, "expected_version": audit["state_version"]}
                if audit is not None and audit.get("state_version") is not None
                else item
            )

    return {
        **agent,
        **({"state_version": session_version} if session_version is not None else {}),
        "applied_operations": applied,
        "pending_confirmations": still_pending,
        "rejected_operations": rejected,
    }
