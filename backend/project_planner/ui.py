from typing import Literal

from project_planner.model import StateEnvelope
from project_planner.planner import PlanAssessment, ScheduledTask

PlanFilter = Literal["Все", "Критический путь", "С конфликтами"]
FILTER_OPTIONS = ["Все", "Критический путь", "С конфликтами"]


def text(value: str) -> dict:
    return {"component_type": "text", "props": {"text": value}}


def card(title: str, nodes: list[dict]) -> dict:
    return {"component_type": "card", "props": {"title": title}, "nodes": nodes}


def form(label: str, action: str) -> dict:
    return {"component_type": "form", "props": {"label": label, "action": action}, "nodes": []}


def matches_filter(item: ScheduledTask, plan_filter: PlanFilter) -> bool:
    match plan_filter:
        case "Критический путь":
            return item.is_critical
        case "С конфликтами":
            return item.has_conflict
        case _:
            return True


def ui_schema(state: StateEnvelope, plan_filter: PlanFilter = "Все") -> dict:
    plan = state.payload
    assessment = PlanAssessment(plan)

    visible_tasks = [item for item in assessment.scheduled if matches_filter(item, plan_filter)]
    visible_ids = {item.task.id for item in visible_tasks}

    timeline_tasks = [
        {
            "id": item.task.id,
            "title": item.task.title,
            "assignee": item.task.assignee,
            "duration_days": item.task.duration_days,
            "start_day": item.start_day,
            "end_day": item.end_day,
            "slack_days": item.slack_days,
            "is_critical": item.is_critical,
            "has_conflict": item.has_conflict,
        }
        for item in visible_tasks
    ]
    timeline_edges = [
        edge for edge in assessment.edges
        if edge["from_task_id"] in visible_ids and edge["to_task_id"] in visible_ids
    ]

    conflict_cards = [
        card(
            f"[{c.severity.upper()}] {c.type}",
            [text(c.message), text(f"Затронутые задачи: {', '.join(c.task_ids)}")],
        )
        for c in assessment.conflicts
    ]

    deadline_info = (
        f" | Целевой дедлайн: день {plan.target_deadline_day}"
        if plan.target_deadline_day is not None
        else ""
    )

    return {
        "schema_version": "1.0",
        "app_id": state.app_id,
        "nodes": [
            card(
                plan.title,
                [
                    text(
                        f"Длительность проекта: {assessment.total_duration_days} дн.{deadline_info} | "
                        f"Конфликтов: {len(assessment.conflicts)}"
                    ),
                    {
                        "component_type": "filter",
                        "props": {
                            "label": "Задачи",
                            "options": FILTER_OPTIONS,
                            "action": "filter_tasks",
                        },
                    },
                    form("Добавить задачу", "add_task"),
                    form("Изменить задачу", "update_task"),
                    form("Добавить зависимость", "add_dependency"),
                    form("Задать дедлайн", "set_deadline"),
                ],
            ),
            card(
                "Конфликты расписания",
                conflict_cards or [text("Конфликтов не обнаружено")],
            ),
            {
                "component_type": "timeline",
                "props": {
                    "total_duration_days": assessment.total_duration_days,
                    "critical_path": assessment.critical_path,
                    "tasks": timeline_tasks,
                    "edges": timeline_edges,
                },
                "nodes": [],
            },
            {
                "component_type": "table",
                "props": {
                    "columns": [
                        {"name": "id", "type": "string", "nullable": False},
                        {"name": "title", "type": "string", "nullable": False},
                        {"name": "assignee", "type": "string", "nullable": False},
                        {"name": "start_day", "type": "number", "nullable": False},
                        {"name": "end_day", "type": "number", "nullable": False},
                        {"name": "slack_days", "type": "number", "nullable": False},
                        {"name": "is_critical", "type": "boolean", "nullable": False},
                    ],
                    "rows": timeline_tasks,
                },
                "nodes": [],
            },
            form("Вернуть итог в чат", "handoff"),
            form("Экспортировать план", "export"),
        ],
    }