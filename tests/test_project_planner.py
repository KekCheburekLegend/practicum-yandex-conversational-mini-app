import json
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import ValidationError

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from project_planner.model import (  # noqa: E402
    Dependency,
    FixtureInput,
    Plan,
    StateEnvelope,
    Task,
    TaskAction,
)
from project_planner.planner import PlanAssessment, apply_operation, handoff  # noqa: E402

FIXTURES = REPO_ROOT / "fixtures" / "project-planner"
ALL_FIXTURES = [
    "web-release",
    "sprint-clean",
    "deadline-conflict",
    "cycle-conflict",
    "overlap-conflict",
]
LABELED_FIXTURES = ["deadline-conflict", "cycle-conflict", "overlap-conflict"]


def load_plan(name: str) -> Plan:
    return Plan.model_validate_json((FIXTURES / f"{name}.json").read_bytes())


def load_expected(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.expected.json").read_text(encoding="utf-8"))


def conflict_types(plan: Plan) -> set[str]:
    return {conflict.type for conflict in PlanAssessment(plan).conflicts}


@pytest.mark.parametrize("name", ALL_FIXTURES)
def test_all_fixtures_validate_against_plan_model(name):
    plan = load_plan(name)
    assert plan.title
    assert plan.tasks
    assert Plan.model_validate_json(plan.model_dump_json()) == plan


@pytest.mark.parametrize("name", LABELED_FIXTURES)
def test_labeled_fixtures_produce_expected_conflicts(name):
    expected = load_expected(name)
    assert expected["fixture"] == name
    assert conflict_types(load_plan(name)) == set(expected["conflicts"])


def test_sprint_clean_fixture_has_no_conflicts():
    assert PlanAssessment(load_plan("sprint-clean")).conflicts == []


def test_web_release_fixture_produces_deadline_overrun():
    assert "deadline_overrun" in conflict_types(load_plan("web-release"))


@pytest.mark.parametrize("name", ["web-release", "sprint-clean", "deadline-conflict", "cycle-conflict"])
def test_dependency_overlap_is_reported_only_for_the_overlap_fixture(name):
    # В web-release лаг -4 уводит старт задачи t4 раньше дня 0. Этот случай
    # относится к negative_gap, а не к накладке внутри календаря проекта.
    assert "dependency_overlap" not in conflict_types(load_plan(name))


def test_dependency_overlap_conflict_contains_both_tasks():
    assessment = PlanAssessment(load_plan("overlap-conflict"))
    overlaps = [conflict for conflict in assessment.conflicts if conflict.type == "dependency_overlap"]
    assert len(overlaps) == 1
    conflict = overlaps[0]
    assert conflict.severity == "critical"
    assert conflict.task_ids == ["api", "ui"]
    assert "api-ui" in conflict.message
    assert {item.task.id: (item.start_day, item.end_day) for item in assessment.scheduled} == {
        "api": (0, 5),
        "ui": (3, 6),
    }


def test_start_to_start_negative_lag_overlap_is_detected():
    plan = Plan(
        title="SS overlap",
        tasks=[
            Task(id="bootstrap", title="Bootstrap", assignee="A", duration_days=3),
            Task(id="main", title="Main", assignee="B", duration_days=4),
            Task(id="helper", title="Helper", assignee="C", duration_days=2),
        ],
        dependencies=[
            Dependency(id="boot-main", from_task_id="bootstrap", to_task_id="main", lag_days=0),
            Dependency(
                id="main-helper",
                from_task_id="main",
                to_task_id="helper",
                relation="start_to_start",
                lag_days=-1,
            ),
        ],
    )

    assessment = PlanAssessment(plan)
    assert [conflict.type for conflict in assessment.conflicts] == ["dependency_overlap"]
    conflict = assessment.conflicts[0]
    assert conflict.task_ids == ["main", "helper"]
    assert "старта" in conflict.message


def test_positive_lags_do_not_create_dependency_overlap():
    plan = Plan(
        title="Positive lags",
        tasks=[
            Task(id="a", title="A", assignee="A", duration_days=2),
            Task(id="b", title="B", assignee="B", duration_days=2),
        ],
        dependencies=[
            Dependency(id="ab", from_task_id="a", to_task_id="b", lag_days=2),
        ],
    )

    assert PlanAssessment(plan).conflicts == []


def test_task_level_deadline_overrun_is_reported():
    late = Plan(
        title="Task deadline",
        tasks=[
            Task(id="a", title="Long task", assignee="A", duration_days=4, deadline_day=3),
        ],
    )
    assessment = PlanAssessment(late)
    assert [conflict.type for conflict in assessment.conflicts] == ["deadline_overrun"]
    conflict = assessment.conflicts[0]
    assert conflict.id == "conflict-task-deadline-a"
    assert conflict.task_ids == ["a"]
    assert conflict.severity == "critical"
    assert "личного дедлайна" in conflict.message

    on_time = Plan(
        title="Task deadline ok",
        tasks=[
            Task(id="a", title="Fits", assignee="A", duration_days=3, deadline_day=3),
        ],
    )
    assert PlanAssessment(on_time).conflicts == []


def test_same_assignee_tasks_keep_assignee_overload_separate():
    plan = Plan(
        title="Assignee overlap",
        tasks=[
            Task(id="a", title="A", assignee="Backend", duration_days=3),
            Task(id="b", title="B", assignee="Backend", duration_days=3),
        ],
    )

    assessment = PlanAssessment(plan)
    assert [conflict.type for conflict in assessment.conflicts] == ["assignee_overload"]
    assert assessment.conflicts[0].task_ids == ["a", "b"]


def test_cycle_fixture_only_reports_cycle_without_crash():
    assessment = PlanAssessment(load_plan("cycle-conflict"))
    assert [conflict.type for conflict in assessment.conflicts] == ["cycle"]
    assert assessment.conflicts[0].severity == "critical"
    assert set(assessment.conflicts[0].task_ids) == {"c1", "c2"}
    assert assessment.critical_path == []
    assert len(assessment.scheduled) == 2


def test_apply_operation_recalculates_schedule_and_critical_path():
    plan = load_plan("sprint-clean")
    before = PlanAssessment(plan)
    assert before.total_duration_days == 9
    assert before.critical_path == ["s1", "s2", "s4"]

    s3 = next(task for task in plan.tasks if task.id == "s3")
    updated_task = Task(
        id=s3.id,
        title=s3.title,
        assignee=s3.assignee,
        duration_days=8,
    )
    updated_plan = apply_operation(
        plan,
        TaskAction(action="update_task", task=updated_task),
    )
    after = PlanAssessment(updated_plan)

    assert after.total_duration_days == 11
    assert after.critical_path == ["s3", "s4"]
    scheduled = {item.task.id: item for item in after.scheduled}
    assert (scheduled["s1"].start_day, scheduled["s1"].end_day) == (0, 4)
    assert (scheduled["s2"].start_day, scheduled["s2"].end_day) == (4, 6)
    assert (scheduled["s3"].start_day, scheduled["s3"].end_day) == (0, 8)
    assert (scheduled["s4"].start_day, scheduled["s4"].end_day) == (8, 11)


def test_task_optional_fields_parse_and_round_trip():
    task = Task(
        id="task-1",
        title="Task with layout",
        duration_days=2,
        start_day=0,
        end_day=2,
        deadline_day=3,
        x=12.5,
        y=10000,
    )
    plan = Plan(title="Layout plan", tasks=[task])

    restored = Plan.model_validate_json(plan.model_dump_json())
    restored_task = restored.tasks[0]
    assert restored_task.start_day == 0
    assert restored_task.end_day == 2
    assert restored_task.deadline_day == 3
    assert restored_task.x == 12.5
    assert restored_task.y == 10000.0


def test_optional_task_fields_remain_optional():
    task = Task(id="task-1", title="Minimal task", duration_days=1)
    assert task.start_day is None
    assert task.end_day is None
    assert task.deadline_day is None
    assert task.x is None
    assert task.y is None


@pytest.mark.parametrize(
    "payload",
    [
        {"id": "a", "title": "A", "duration_days": 1, "start_day": 5, "end_day": 4},
        {"id": "a", "title": "A", "duration_days": 1, "start_day": 5, "deadline_day": 4},
        {"id": "a", "title": "A", "duration_days": 1, "start_day": -1},
        {"id": "a", "title": "A", "duration_days": 1, "end_day": -1},
        {"id": "a", "title": "A", "duration_days": 1, "deadline_day": -1},
        {"id": "a", "title": "A", "duration_days": 1, "x": -0.1},
        {"id": "a", "title": "A", "duration_days": 1, "x": 10000.1},
        {"id": "a", "title": "A", "duration_days": 1, "y": -1},
        {"id": "a", "title": "A", "duration_days": 1, "y": 10001},
    ],
)
def test_invalid_optional_task_fields_are_rejected(payload):
    with pytest.raises(ValidationError):
        Task.model_validate(payload)


@pytest.mark.parametrize("name", ALL_FIXTURES)
def test_fixture_allowlist_accepts_all_fixture_names(name):
    assert FixtureInput(kind="fixture", fixture=name).fixture == name


def test_fixture_allowlist_rejects_unknown_fixture():
    with pytest.raises(ValidationError):
        FixtureInput(kind="fixture", fixture="unknown-fixture")


def test_handoff_includes_conflicts_critical_path_and_state_version():
    state = StateEnvelope(
        session_id="session-1",
        state_version=7,
        payload=load_plan("deadline-conflict"),
        updated_at=datetime.now(UTC),
    )

    result = handoff(state, "conversation-1")
    assert result["state_version"] == 7
    assert result["result"]["critical_path"] == ["m1", "m2"]
    assert [conflict["type"] for conflict in result["result"]["conflicts"]] == ["deadline_overrun"]
    assert result["result"]["conflicts"][0]["task_ids"] == ["m1", "m2"]
    assert {task["id"] for task in result["result"]["tasks"]} == {"m1", "m2"}
