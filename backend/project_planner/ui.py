from typing import Literal

from project_planner.model import StateEnvelope
from project_planner.planner import PlanAssessment, PlanConflict, ScheduledTask

PlanFilter = Literal["Все", "Только конфликты", "Критический путь"]
FILTER_OPTIONS = ["Все", "Только конфликты", "Критический путь"]
TABLE_COLUMNS = ["ID", "Задача", "Исполнитель", "Старт", "Финиш", "Резерв", "Критическая"]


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
        case "Только конфликты":
            return item.has_conflict
        case _:
            return True


def timeline_text(item: ScheduledTask) -> str:
    markers = []
    if item.is_critical:
        markers.append("критическая")
    if item.has_conflict:
        markers.append("конфликт")
    suffix = f" [{', '.join(markers)}]" if markers else ""
    return f"{item.task.title}{suffix}"


def conflict_text(conflict: PlanConflict) -> dict:
    tasks = ", ".join(conflict.task_ids) or "нет"
    return text(f"[{conflict.severity.upper()}] {conflict.type}: {conflict.message} (задачи: {tasks})")


def graph_node(assessment: PlanAssessment, visible_tasks: list[ScheduledTask]) -> dict:
    visible_ids = {item.task.id for item in visible_tasks}
    return {
        "component_type": "graph",
        "props": {
            "title": "Граф зависимостей",
            "nodes": [
                {
                    "id": item.task.id,
                    "label": item.task.title,
                    "critical": item.is_critical,
                    "conflict": item.has_conflict,
                }
                for item in visible_tasks
            ],
            "edges": [
                {
                    "from": edge["from_task_id"],
                    "to": edge["to_task_id"],
                    "label": edge["relation"],
                }
                for edge in assessment.edges
                if edge["from_task_id"] in visible_ids and edge["to_task_id"] in visible_ids
            ],
        },
    }


def timeline_node(visible_tasks: list[ScheduledTask]) -> dict:
    return {
        "component_type": "timeline",
        "props": {
            "items": [
                {"date": f"День {item.start_day}–{item.end_day}", "text": timeline_text(item)}
                for item in visible_tasks
            ],
        },
    }


def table_node(visible_tasks: list[ScheduledTask]) -> dict:
    return {
        "component_type": "table",
        "props": {
            "columns": list(TABLE_COLUMNS),
            "rows": [
                [
                    item.task.id,
                    item.task.title,
                    item.task.assignee,
                    str(item.start_day),
                    str(item.end_day),
                    str(item.slack_days),
                    "Да" if item.is_critical else "Нет",
                ]
                for item in visible_tasks
            ],
        },
    }


def ui_schema(state: StateEnvelope, plan_filter: PlanFilter = "Все") -> dict:
    plan = state.payload
    assessment = PlanAssessment(plan)
    visible_tasks = [item for item in assessment.scheduled if matches_filter(item, plan_filter)]

    summary = [text(f"Длительность проекта: {assessment.total_duration_days} дн.")]
    if plan.target_deadline_day is not None:
        summary.append(text(f"Целевой дедлайн: день {plan.target_deadline_day}"))
    summary.extend([
        text(f"Конфликтов: {len(assessment.conflicts)}"),
        {
            "component_type": "filter",
            "props": {
                "label": "Задачи",
                "options": list(FILTER_OPTIONS),
                "action": "filter_tasks",
            },
        },
        form("Добавить задачу", "add_task"),
        form("Изменить задачу", "update_task"),
        form("Добавить зависимость", "add_dependency"),
        form("Задать дедлайн", "set_deadline"),
    ])

    conflicts = [conflict_text(conflict) for conflict in assessment.conflicts] or [
        text("Конфликтов не обнаружено")
    ]

    return {
        "schema_version": "1.0",
        "app_id": state.app_id,
        "nodes": [
            card(plan.title, summary),
            card("Конфликты расписания", conflicts),
            graph_node(assessment, visible_tasks),
            timeline_node(visible_tasks),
            table_node(visible_tasks),
            form("Вернуть итог в чат", "handoff"),
            form("Экспортировать план", "export"),
        ],
    }
