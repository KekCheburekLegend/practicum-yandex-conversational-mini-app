from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator, StrictInt

APP_ID = "project-planner"
APP_VERSION = "1.0.0"
STATE_SCHEMA_VERSION = "1.0"
MAX_TASKS = 80
MAX_DEPENDENCIES = 160
MAX_STATE_VERSION = (2 ** 53) - 1

Identifier = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Version = Annotated[StrictInt, Field(ge=1, le=MAX_STATE_VERSION)]
FixtureName = Literal[
    "web-release",
    "sprint-clean",
    "deadline-conflict",
    "cycle-conflict",
    "overlap-conflict",
]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Task(Model):
    id: Identifier
    title: Title
    assignee: Title = "Unassigned"
    duration_days: int = Field(strict=True, ge=1, le=365)
    # Необязательные поля для импорта уже составленного расписания.
    # Планировщик по-прежнему вычисляет start_day/end_day через CPM,
    # а эти значения используются как исходные данные/подсказки.
    start_day: int | None = Field(default=None, strict=True, ge=0)
    end_day: int | None = Field(default=None, strict=True, ge=0)
    deadline_day: int | None = Field(default=None, strict=True, ge=0)
    # Координаты карточки задачи на графе, условная сетка 0..10000.
    x: float | None = Field(default=None, ge=0, le=10000, allow_inf_nan=False)
    y: float | None = Field(default=None, ge=0, le=10000, allow_inf_nan=False)

    @model_validator(mode="after")
    def valid_day_ranges(self) -> Self:
        if self.start_day is not None and self.end_day is not None and self.end_day < self.start_day:
            raise ValueError("end_day не может быть меньше start_day")
        if self.start_day is not None and self.deadline_day is not None and self.deadline_day < self.start_day:
            raise ValueError("deadline_day не может быть меньше start_day")
        return self


class Dependency(Model):
    id: Identifier
    from_task_id: Identifier
    to_task_id: Identifier
    relation: Literal["finish_to_start", "start_to_start"] = "finish_to_start"
    lag_days: int = Field(default=0, strict=True, ge=-30, le=90)

    @model_validator(mode="after")
    def not_self_loop(self) -> Self:
        if self.from_task_id == self.to_task_id:
            raise ValueError("Задача не может зависеть сама от себя")
        return self


def unique_ids(items: list, kind: str) -> set[str]:
    ids = {item.id for item in items}
    if len(ids) != len(items):
        raise ValueError(f"Duplicate {kind} ID")
    return ids


class Plan(Model):
    title: Title
    target_deadline_day: int | None = Field(default=None, strict=True, ge=1, le=3650)
    tasks: list[Task] = Field(default_factory=list, max_length=MAX_TASKS)
    dependencies: list[Dependency] = Field(default_factory=list, max_length=MAX_DEPENDENCIES)

    @model_validator(mode="after")
    def validate_integrity(self) -> Self:
        task_ids = unique_ids(self.tasks, "task")
        unique_ids(self.dependencies, "dependency")
        pairs = set()
        for dep in self.dependencies:
            if dep.from_task_id not in task_ids or dep.to_task_id not in task_ids:
                raise ValueError(f"Dependency {dep.id} references an unknown task")
            pair = (dep.from_task_id, dep.to_task_id)
            if pair in pairs:
                raise ValueError(f"Duplicate dependency between {dep.from_task_id} and {dep.to_task_id}")
            pairs.add(pair)
        return self


class StateEnvelope(Model):
    session_id: str
    app_id: Literal["project-planner"] = APP_ID
    app_version: str = APP_VERSION
    state_schema_version: Literal["1.0"] = STATE_SCHEMA_VERSION
    state_version: Version
    payload: Plan
    updated_at: datetime


class FixtureInput(Model):
    kind: Literal["fixture"]
    fixture: FixtureName


class StructuredInput(Model):
    kind: Literal["structured"]
    plan: Plan


class Launch(Model):
    conversation_id: Identifier
    input: Annotated[FixtureInput | StructuredInput, Field(discriminator="kind")]


class TaskAction(Model):
    action: Literal["add_task", "update_task"]
    task: Task


class AddDependency(Model):
    action: Literal["add_dependency"]
    dependency: Dependency


class RemoveDependency(Model):
    action: Literal["remove_dependency"]
    dependency_id: Identifier


class SetDeadline(Model):
    action: Literal["set_deadline"]
    target_deadline_day: int | None = Field(default=None, strict=True, ge=1, le=3650)


class DeleteTask(Model):
    action: Literal["delete_task"]
    task_id: Identifier


class BulkShiftDurations(Model):
    action: Literal["bulk_shift_durations"]
    task_ids: list[Identifier] = Field(min_length=2, max_length=MAX_TASKS)
    delta_days: int = Field(strict=True, ge=-60, le=180)

    @model_validator(mode="after")
    def distinct_tasks(self) -> Self:
        if len(set(self.task_ids)) != len(self.task_ids):
            raise ValueError("Bulk shift requires distinct task IDs")
        return self


class ExportPlan(Model):
    action: Literal["export"]


Operation = Annotated[
    TaskAction | AddDependency | RemoveDependency | SetDeadline | DeleteTask | BulkShiftDurations | ExportPlan,
    Field(discriminator="action"),
]


class ActionRequest(Model):
    expected_version: Version
    operation: Operation


class Decision(Model):
    decision: Literal["approve", "reject"]
    expected_version: Version