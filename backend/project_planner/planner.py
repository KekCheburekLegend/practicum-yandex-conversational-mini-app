from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Literal

from project_planner.model import (AddDependency, BulkShiftDurations,
                   DeleteTask, Dependency,
                   Operation, Plan,
                   RemoveDependency, SetDeadline,
                   Task, TaskAction,
                   StateEnvelope)


class InvalidAction(ValueError):
    pass


def upsert(items: list, item, add: bool) -> None:
    for index, existing in enumerate(items):
        if existing["id"] == item.id:
            if add:
                raise InvalidAction(f"ID {item.id} is already in use")
            items[index] = item.model_dump(mode="json")
            return
    if not add:
        raise InvalidAction(f"Unknown ID {item.id}")
    items.append(item.model_dump(mode="json"))


def apply_operation(plan: Plan, operation: Operation) -> Plan:
    payload = plan.model_dump(mode="json")
    match operation:
        case TaskAction(action=action, task=task):
            upsert(payload["tasks"], task, action == "add_task")
        case AddDependency(dependency=dependency):
            upsert(payload["dependencies"], dependency, add=True)
        case RemoveDependency(dependency_id=dependency_id):
            if not any(d["id"] == dependency_id for d in payload["dependencies"]):
                raise InvalidAction(f"Unknown dependency {dependency_id}")
            payload["dependencies"] = [d for d in payload["dependencies"] if d["id"] != dependency_id]
        case SetDeadline(target_deadline_day=target_deadline_day):
            payload["target_deadline_day"] = target_deadline_day
        case DeleteTask(task_id=task_id):
            if not any(t["id"] == task_id for t in payload["tasks"]):
                raise InvalidAction(f"Unknown task {task_id}")
            payload["tasks"] = [t for t in payload["tasks"] if t["id"] != task_id]
            payload["dependencies"] = [
                d for d in payload["dependencies"]
                if d["from_task_id"] != task_id and d["to_task_id"] != task_id
            ]
        case BulkShiftDurations(task_ids=task_ids, delta_days=delta_days):
            target_set = set(task_ids)
            found = {t["id"] for t in payload["tasks"]} & target_set
            if found != target_set:
                raise InvalidAction("Unknown task ID in bulk shift")
            for t in payload["tasks"]:
                if t["id"] in target_set:
                    new_dur = t["duration_days"] + delta_days
                    if new_dur < 1 or new_dur > 365:
                        raise InvalidAction(f"Resulting duration for task {t['id']} is out of bounds (1..365)")
                    t["duration_days"] = new_dur
        case _:
            raise InvalidAction("Operation does not update the plan")
    return Plan.model_validate(payload)


@dataclass
class ScheduledTask:
    task: Task
    start_day: int
    end_day: int
    slack_days: int
    is_critical: bool
    has_conflict: bool


@dataclass
class PlanConflict:
    id: str
    type: Literal[
        "cycle",
        "deadline_overrun",
        "assignee_overload",
        "negative_gap",
        "dependency_overlap",
    ]
    severity: Literal["critical", "warning"]
    task_ids: list[str]
    message: str


class PlanAssessment:
    """Расчёт графа зависимостей (CPM), критического пути и конфликтов."""

    def __init__(self, plan: Plan):
        self.plan = plan
        self.tasks_map: dict[str, Task] = {t.id: t for t in plan.tasks}
        self.conflicts: list[PlanConflict] = []
        self.scheduled: list[ScheduledTask] = []
        self.edges: list[dict] = []
        self.critical_path: list[str] = []
        self.total_duration_days: int = 0
        self._evaluate()

    def _evaluate(self) -> None:
        in_degree: dict[str, int] = {tid: 0 for tid in self.tasks_map}
        outgoing: dict[str, list[Dependency]] = defaultdict(list)
        incoming: dict[str, list[Dependency]] = defaultdict(list)

        for dep in self.plan.dependencies:
            outgoing[dep.from_task_id].append(dep)
            incoming[dep.to_task_id].append(dep)
            in_degree[dep.to_task_id] += 1

        # Топологическая сортировка графа
        queue = deque([tid for tid, deg in in_degree.items() if deg == 0])
        topo_order: list[str] = []
        while queue:
            curr = queue.popleft()
            topo_order.append(curr)
            for dep in outgoing[curr]:
                in_degree[dep.to_task_id] -= 1
                if in_degree[dep.to_task_id] == 0:
                    queue.append(dep.to_task_id)

        # Конфликт 1: Циклическая зависимость в графе
        if len(topo_order) != len(self.tasks_map):
            cycle_ids = [tid for tid, deg in in_degree.items() if deg > 0]
            self.conflicts.append(
                PlanConflict(
                    id="conflict-cycle",
                    type="cycle",
                    severity="critical",
                    task_ids=cycle_ids,
                    message=f"Циклическая зависимость между задачами: {', '.join(cycle_ids)}",
                )
            )
            conflict_set = set(cycle_ids)
            self.scheduled = [
                ScheduledTask(t, 0, t.duration_days, 0, False, t.id in conflict_set)
                for t in self.plan.tasks
            ]
            self.edges = [
                {
                    "id": d.id,
                    "from_task_id": d.from_task_id,
                    "to_task_id": d.to_task_id,
                    "relation": d.relation,
                    "lag_days": d.lag_days,
                    "is_critical": False,
                    "has_conflict": d.from_task_id in conflict_set and d.to_task_id in conflict_set,
                }
                for d in self.plan.dependencies
            ]
            return

        es: dict[str, int] = {}
        ef: dict[str, int] = {}
        for tid in topo_order:
            task = self.tasks_map[tid]
            start = 0
            for dep in incoming[tid]:
                base_time = ef[dep.from_task_id] if dep.relation == "finish_to_start" else es[dep.from_task_id]
                candidate = max(0, base_time + dep.lag_days)
                if base_time + dep.lag_days < 0:
                    self.conflicts.append(
                        PlanConflict(
                            id=f"conflict-gap-{dep.id}",
                            type="negative_gap",
                            severity="warning",
                            task_ids=[dep.from_task_id, tid],
                            message=f"Отрицательный сдвиг уводит старт '{task.title}' раньше начала проекта",
                        )
                    )
                start = max(start, candidate)
            es[tid] = start
            ef[tid] = start + task.duration_days

        self.total_duration_days = max(ef.values(), default=0)

        # Конфликт 2: Накладка задач из-за отрицательного лага зависимости.
        self._add_dependency_overlaps(es, ef)

        # Обратный проход (Late Start / Late Finish)
        ls: dict[str, int] = {}
        lf: dict[str, int] = {}
        for tid in reversed(topo_order):
            task = self.tasks_map[tid]
            finish = self.total_duration_days
            for dep in outgoing[tid]:
                if dep.relation == "finish_to_start":
                    finish = min(finish, ls[dep.to_task_id] - dep.lag_days)
                else:
                    finish = min(finish, ls[dep.to_task_id] - dep.lag_days + task.duration_days)
            lf[tid] = finish
            ls[tid] = finish - task.duration_days

        self.critical_path = [tid for tid in topo_order if es[tid] == ls[tid]]
        critical_set = set(self.critical_path)

        # Конфликт 3: Срыв общего дедлайна проекта
        if self.plan.target_deadline_day is not None and self.total_duration_days > self.plan.target_deadline_day:
            overrun = self.total_duration_days - self.plan.target_deadline_day
            self.conflicts.append(
                PlanConflict(
                    id="conflict-deadline",
                    type="deadline_overrun",
                    severity="critical",
                    task_ids=self.critical_path,
                    message=(
                        f"Срыв дедлайна на {overrun} дн. "
                        f"(расчётный срок {self.total_duration_days} дн. при лимите {self.plan.target_deadline_day} дн.)"
                    ),
                )
            )

        # Конфликт 3b: Срыв личного дедлайна задачи
        for tid in topo_order:
            task = self.tasks_map[tid]
            if task.deadline_day is not None and ef[tid] > task.deadline_day:
                overrun = ef[tid] - task.deadline_day
                self.conflicts.append(
                    PlanConflict(
                        id=f"conflict-task-deadline-{tid}",
                        type="deadline_overrun",
                        severity="critical",
                        task_ids=[tid],
                        message=(
                            f"Задача '{task.title}' завершается в день {ef[tid]}, "
                            f"позже личного дедлайна {task.deadline_day} дн. "
                            f"(просрочка {overrun} дн.)"
                        ),
                    )
                )

        # Конфликт 4: Перегрузка исполнителя (накладка параллельных задач)
        by_assignee: dict[str, list[str]] = defaultdict(list)
        for tid in topo_order:
            by_assignee[self.tasks_map[tid].assignee].append(tid)

        for assignee, tids in by_assignee.items():
            if assignee.lower() == "unassigned":
                continue
            for i in range(len(tids)):
                for j in range(i + 1, len(tids)):
                    t1, t2 = tids[i], tids[j]
                    if max(es[t1], es[t2]) < min(ef[t1], ef[t2]):
                        self.conflicts.append(
                            PlanConflict(
                                id=f"conflict-overload-{t1}-{t2}",
                                type="assignee_overload",
                                severity="warning",
                                task_ids=[t1, t2],
                                message=(
                                    f"Перегрузка исполнителя {assignee}: пересекаются "
                                    f"'{self.tasks_map[t1].title}' и '{self.tasks_map[t2].title}'"
                                ),
                            )
                        )

        conflict_task_ids = {tid for c in self.conflicts for tid in c.task_ids}
        self.scheduled = [
            ScheduledTask(
                task=self.tasks_map[tid],
                start_day=es[tid],
                end_day=ef[tid],
                slack_days=ls[tid] - es[tid],
                is_critical=tid in critical_set,
                has_conflict=tid in conflict_task_ids,
            )
            for tid in topo_order
        ]

        self.edges = [
            {
                "id": dep.id,
                "from_task_id": dep.from_task_id,
                "to_task_id": dep.to_task_id,
                "relation": dep.relation,
                "lag_days": dep.lag_days,
                "is_critical": (dep.from_task_id in critical_set) and (dep.to_task_id in critical_set),
                "has_conflict": (dep.from_task_id in conflict_task_ids) and (dep.to_task_id in conflict_task_ids),
            }
            for dep in self.plan.dependencies
        ]

    def _add_dependency_overlaps(self, es: dict[str, int], ef: dict[str, int]) -> None:
        """Добавляет критические конфликты ``dependency_overlap``.

        Отрицательный лаг разрешает задачам пересекаться по времени. Конфликтом
        считаем только фактическую накладку в календаре проекта:

        * ``finish_to_start``: ``es[to] < ef[from]`` — преемник начался до
          завершения предшественника;
        * ``start_to_start``: ``es[to] < es[from]`` — преемник начался раньше
          предшественника, то есть предшественник стартует после преемника.

        Дополнительно требуется ``lag_days < 0``. Положительные лаги и
        параллельные задачи без зависимости не могут дать этот конфликт.
        Если отрицательный лаг уводит расчётный старт раньше дня 0, то он уже
        отмечен предупреждением ``negative_gap``; ``dependency_overlap`` в
        этом случае не дублируется. Если другая зависимость сдвигает преемника
        позже, фактической накладки нет и конфликт не создаётся.
        """
        for dep in self.plan.dependencies:
            if dep.lag_days >= 0:
                continue

            predecessor = self.tasks_map[dep.from_task_id]
            successor = self.tasks_map[dep.to_task_id]
            anchor = ef[dep.from_task_id] if dep.relation == "finish_to_start" else es[dep.from_task_id]

            # Такие лаги относятся к negative_gap, а не к накладке внутри плана.
            if anchor + dep.lag_days < 0:
                continue

            if dep.relation == "finish_to_start":
                overlaps = es[dep.to_task_id] < ef[dep.from_task_id]
                boundary = f"завершения '{predecessor.title}' (день {ef[dep.from_task_id]})"
            else:
                overlaps = es[dep.to_task_id] < es[dep.from_task_id]
                boundary = f"старта '{predecessor.title}' (день {es[dep.from_task_id]})"

            if overlaps:
                self.conflicts.append(
                    PlanConflict(
                        id=f"conflict-overlap-{dep.id}",
                        type="dependency_overlap",
                        severity="critical",
                        task_ids=[dep.from_task_id, dep.to_task_id],
                        message=(
                            f"Накладка по зависимости {dep.id} (лаг {dep.lag_days} дн.): "
                            f"'{successor.title}' начинается в день {es[dep.to_task_id]} "
                            f"раньше {boundary}"
                        ),
                    )
                )


def handoff(state: StateEnvelope, conversation_id: str) -> dict:
    plan = state.payload

    assessment = PlanAssessment(plan)
    tasks_out = [
        {
            **item.task.model_dump(mode="json"),
            "start_day": item.start_day,
            "end_day": item.end_day,
            "slack_days": item.slack_days,
            "is_critical": item.is_critical,
            "has_conflict": item.has_conflict,
        }
        for item in assessment.scheduled
    ]
    return {
        "app_id": state.app_id,
        "session_id": state.session_id,
        "conversation_id": conversation_id,
        "state_version": state.state_version,
        "result": {
            "title": plan.title,
            "target_deadline_day": plan.target_deadline_day,
            "total_duration_days": assessment.total_duration_days,
            "critical_path": assessment.critical_path,
            "tasks": tasks_out,
            "dependencies": assessment.edges,
            "conflicts": [
                {
                    "id": c.id,
                    "type": c.type,
                    "severity": c.severity,
                    "task_ids": c.task_ids,
                    "message": c.message,
                }
                for c in assessment.conflicts
            ],
        },
    }
