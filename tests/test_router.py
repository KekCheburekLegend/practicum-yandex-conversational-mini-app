"""DB-free contract tests for the router backends and factory."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

import pytest

from router.factory import (
    DEFAULT_ARTIFACT_DIR,
    DEFAULT_HF_REPO,
    RouterUnavailableError,
    build_router,
)
from router.neural import OnnxE5Router, RouteOutcome
from router.protocol import RouterProtocol
from router.rule_based import (
    DATA_EXPLORER,
    PROJECT_PLANNER,
    RESEARCH_BOARD,
    RuleBasedRouter,
)

# 32 labelled Russian/English queries per app.  This is the routing control set
# from docs/architecture.md: at least 90 examples and at least 90% accuracy.
CONTROL_SET: list[tuple[str, str]] = [
    # Data Explorer (32)
    ("Загрузи CSV с продажами за квартал.", DATA_EXPLORER),
    ("Проанализируй датасет продаж.", DATA_EXPLORER),
    ("Построй дашборд по выручке.", DATA_EXPLORER),
    ("Покажи среднюю выручку по категориям.", DATA_EXPLORER),
    ("Отфильтруй строки, где регион равен Москве.", DATA_EXPLORER),
    ("Сгруппируй данные по месяцам.", DATA_EXPLORER),
    ("Что если увеличить цены на десять процентов?", DATA_EXPLORER),
    ("Сделай сводку по таблице.", DATA_EXPLORER),
    ("Найди медиану и среднее по колонке amount.", DATA_EXPLORER),
    ("Импортируй JSON файл и покажи первые строки.", DATA_EXPLORER),
    ("Сколько продаж было в каждом регионе?", DATA_EXPLORER),
    ("Посчитай сумму заказов по категориям.", DATA_EXPLORER),
    ("Построй график выручки по дням.", DATA_EXPLORER),
    ("Сравни продажи двух филиалов.", DATA_EXPLORER),
    ("Очисти таблицу от пустых значений.", DATA_EXPLORER),
    ("Покажи статистику по датасету.", DATA_EXPLORER),
    ("Сделай срез данных по статусу заказа.", DATA_EXPLORER),
    ("Визуализируй распределение заказов.", DATA_EXPLORER),
    ("Upload a CSV file with monthly revenue.", DATA_EXPLORER),
    ("Analyze the sales dataset and show the average order value.", DATA_EXPLORER),
    ("Build a dashboard for revenue by region.", DATA_EXPLORER),
    ("Filter rows where category equals books.", DATA_EXPLORER),
    ("Group the data by month and sum the amounts.", DATA_EXPLORER),
    ("What if we increase the price by ten percent?", DATA_EXPLORER),
    ("Show summary statistics for this table.", DATA_EXPLORER),
    ("Plot monthly sales as a bar chart.", DATA_EXPLORER),
    ("Import a JSON dataset and preview the first rows.", DATA_EXPLORER),
    ("Calculate the median revenue per region.", DATA_EXPLORER),
    ("Compare sales across branches.", DATA_EXPLORER),
    ("Show the distribution of order amounts in the table.", DATA_EXPLORER),
    ("Загрузи Excel и построй сводную таблицу.", DATA_EXPLORER),
    ("Покажи топ-10 товаров по выручке.", DATA_EXPLORER),
    # Project Planner (32)
    ("Построй план проекта с задачами и дедлайнами.", PROJECT_PLANNER),
    ("Добавь задачу в спринт и назначь исполнителя.", PROJECT_PLANNER),
    ("Пересчитай расписание после переноса дедлайна.", PROJECT_PLANNER),
    ("Найди конфликты в графике работ.", PROJECT_PLANNER),
    ("Покажи критический путь проекта.", PROJECT_PLANNER),
    ("Установи зависимость между бэкендом и фронтендом.", PROJECT_PLANNER),
    ("Сдвинь все задачи на два дня.", PROJECT_PLANNER),
    ("Создай веху релиза и срок сдачи.", PROJECT_PLANNER),
    ("Проверь пересечение задач у сотрудников.", PROJECT_PLANNER),
    ("Удали задачу из бэклога.", PROJECT_PLANNER),
    ("Перепланируй проект на следующую неделю.", PROJECT_PLANNER),
    ("Покажи загрузку команды по задачам.", PROJECT_PLANNER),
    ("Оцени длительность задач в спринте.", PROJECT_PLANNER),
    ("Добавь предшественника для задачи дизайна.", PROJECT_PLANNER),
    ("Найди двойное бронирование ресурса.", PROJECT_PLANNER),
    ("Перенеси дедлайн релиза на пятницу.", PROJECT_PLANNER),
    ("Построй диаграмму Ганта для проекта.", PROJECT_PLANNER),
    ("Покажи задачи с просроченным сроком.", PROJECT_PLANNER),
    ("Создай план работ на месяц.", PROJECT_PLANNER),
    ("Build a project schedule with tasks and deadlines.", PROJECT_PLANNER),
    ("Add a dependency between backend and frontend tasks.", PROJECT_PLANNER),
    ("Reschedule all overdue tasks to next week.", PROJECT_PLANNER),
    ("Set a deadline for the design review.", PROJECT_PLANNER),
    ("Detect conflicts in the sprint plan.", PROJECT_PLANNER),
    ("Show the critical path for the release project.", PROJECT_PLANNER),
    ("Add a milestone for the beta release.", PROJECT_PLANNER),
    ("Move all tasks by two days.", PROJECT_PLANNER),
    ("Find overlapping tasks for the team.", PROJECT_PLANNER),
    ("Create a task and assign it to Alice.", PROJECT_PLANNER),
    ("Recalculate the timeline after a deadline change.", PROJECT_PLANNER),
    ("Show the team resource capacity in the project plan.", PROJECT_PLANNER),
    ("Add two tasks to the backlog for the next sprint.", PROJECT_PLANNER),
    # Research Board (32)
    ("Собери источники по теме городских деревьев.", RESEARCH_BOARD),
    ("Добавь утверждение о снижении температуры.", RESEARCH_BOARD),
    ("Свяжи доказательство с утверждением.", RESEARCH_BOARD),
    ("Найди противоречия между источниками.", RESEARCH_BOARD),
    ("Построй доску исследования.", RESEARCH_BOARD),
    ("Проверь факты в статье.", RESEARCH_BOARD),
    ("Разреши противоречие между двумя источниками.", RESEARCH_BOARD),
    ("Добавь ссылку на научную статью.", RESEARCH_BOARD),
    ("Покажи неподтверждённые утверждения.", RESEARCH_BOARD),
    ("Собери литературу по теме.", RESEARCH_BOARD),
    ("Отметь источник как ненадёжный.", RESEARCH_BOARD),
    ("Какие утверждения не имеют доказательств?", RESEARCH_BOARD),
    ("Построй граф связей между доказательствами.", RESEARCH_BOARD),
    ("Добавь карточку с гипотезой.", RESEARCH_BOARD),
    ("Найди расхождения в данных исследования.", RESEARCH_BOARD),
    ("Свяжи источники с тезисами.", RESEARCH_BOARD),
    ("Проведи фактчекинг заявлений.", RESEARCH_BOARD),
    ("Собери evidence для каждой гипотезы.", RESEARCH_BOARD),
    ("Обнови доску исследования после ревью.", RESEARCH_BOARD),
    ("Collect sources for the literature review.", RESEARCH_BOARD),
    ("Link each claim to supporting evidence.", RESEARCH_BOARD),
    ("Find contradictions between the sources.", RESEARCH_BOARD),
    ("Build a research board for the hypothesis.", RESEARCH_BOARD),
    ("Add a claim about urban heat islands.", RESEARCH_BOARD),
    ("Check the facts in this paper.", RESEARCH_BOARD),
    ("Resolve the contradiction between two studies.", RESEARCH_BOARD),
    ("Show unsupported claims on the board.", RESEARCH_BOARD),
    ("Add a citation for the new source.", RESEARCH_BOARD),
    ("Which claims lack evidence?", RESEARCH_BOARD),
    ("Export the research board with all evidence.", RESEARCH_BOARD),
    ("Update the hypothesis and link two sources.", RESEARCH_BOARD),
    ("Verify the facts about urban trees.", RESEARCH_BOARD),
]

# Queries that carry no decisive evidence or pull two apps in opposite
# directions.  None of them may launch an app automatically.
AMBIGUOUS_QUERIES = [
    "Привет! Что ты умеешь?",
    "Помоги мне с этим.",
    "Расскажи анекдот.",
    "Открой настройки профиля.",
    "Сравни данные и источники.",
    "Составь план исследования.",
    "Проанализируй проект.",
    "Сделай что-нибудь полезное.",
    "What can you do?",
    "Compare the data and the sources.",
]

APP_IDS = (DATA_EXPLORER, PROJECT_PLANNER, RESEARCH_BOARD)

ROUTING_CASES = Path(__file__).resolve().parents[1] / "evaluator" / "routing_cases.json"


def test_evaluator_cases_stay_in_sync_with_the_control_set():
    data = json.loads(ROUTING_CASES.read_text(encoding="utf-8"))
    assert [(case["query"], case["expected"]) for case in data["decisive"]] == CONTROL_SET
    assert [case["query"] for case in data["safety"]] == AMBIGUOUS_QUERIES


def test_control_set_is_large_and_balanced():
    counts = Counter(app_id for _, app_id in CONTROL_SET)
    assert len(CONTROL_SET) >= 90
    assert set(counts) == set(APP_IDS)
    assert all(counts[app_id] >= 30 for app_id in APP_IDS), counts


def test_rule_based_accuracy_on_control_set():
    router = RuleBasedRouter()
    misses: list[str] = []

    for query, expected in CONTROL_SET:
        outcome = router.route(query)
        if outcome.status != "matched" or outcome.app_id != expected:
            misses.append(
                f"{query!r}: expected {expected}, got "
                f"{outcome.status}/{outcome.app_id} ({outcome.reason})"
            )

    accuracy = 1.0 - len(misses) / len(CONTROL_SET)
    assert accuracy >= 0.90, f"accuracy={accuracy:.3f}\n" + "\n".join(misses)


def test_matched_outcome_contract():
    outcome = RuleBasedRouter().route("Построй план проекта с задачами и дедлайнами.")
    assert outcome.status == "matched"
    assert outcome.app_id == PROJECT_PLANNER
    assert outcome.candidates == [PROJECT_PLANNER]
    assert 0.65 <= outcome.confidence <= 1.0
    assert outcome.model_version == "rule-based-v1"
    assert set(outcome.scores) == {*APP_IDS, "unknown"}
    assert outcome.reason == "matched"


@pytest.mark.parametrize("query", AMBIGUOUS_QUERIES)
def test_unknown_and_ambiguous_queries_are_safe(query):
    outcome = RuleBasedRouter().route(query)
    assert outcome.status in {"manual_selection", "chat"}
    assert outcome.app_id is None
    if outcome.status == "manual_selection":
        assert len(outcome.candidates) == 2
        assert len(set(outcome.candidates)) == 2
        assert set(outcome.candidates) <= set(APP_IDS)
    else:
        assert outcome.candidates == []
        assert outcome.reason == "no_intent_evidence"
    assert outcome.model_version == "rule-based-v1"


def test_off_topic_query_is_a_chat_turn_not_an_app_launch():
    outcome = RuleBasedRouter().route("Привет! Расскажи анекдот.")
    assert outcome.status == "chat"
    assert outcome.app_id is None
    assert outcome.candidates == []
    assert outcome.reason == "no_intent_evidence"


def test_keyword_conflict_between_apps_stays_manual_selection():
    outcome = RuleBasedRouter().route("Сравни данные и источники.")
    assert outcome.status == "manual_selection"
    assert outcome.app_id is None
    assert set(outcome.candidates) <= set(APP_IDS)


def test_dataset_hint_boosts_data_explorer():
    router = RuleBasedRouter()
    query = "покажи статистику"

    without_dataset = router.route(query)
    assert without_dataset.status == "manual_selection"
    assert without_dataset.app_id is None

    with_dataset = router.route(query, has_dataset=True)
    assert with_dataset.status == "matched"
    assert with_dataset.app_id == DATA_EXPLORER
    assert with_dataset.reason == "matched_with_dataset_boost"
    assert (
        with_dataset.scores[DATA_EXPLORER]
        > without_dataset.scores[DATA_EXPLORER]
    )


def test_protocol_runtime_check_accepts_both_backends():
    assert isinstance(RuleBasedRouter(), RouterProtocol)
    # The protocol is structural: the class itself exposes ``route`` and passes
    # without loading model artifacts.
    assert isinstance(OnnxE5Router, RouterProtocol)


def test_factory_rule_backend(monkeypatch):
    monkeypatch.setenv("ROUTER_BACKEND", "rule")
    router = build_router(OnnxE5Router)
    assert isinstance(router, RuleBasedRouter)
    assert isinstance(router, RouterProtocol)


def test_factory_auto_without_artifacts_stays_offline(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTER_BACKEND", "auto")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))
    monkeypatch.delenv("ROUTER_ALLOW_DOWNLOAD", raising=False)

    import router.neural as neural

    def fail_download(*args, **kwargs):
        raise AssertionError("auto mode must never call Hugging Face")

    # The source RAG router downloads via hf_hub_download; guard the symbol that
    # actually exists so auto mode still cannot reach the network.
    monkeypatch.setattr(neural, "hf_hub_download", fail_download)

    assert isinstance(build_router(), RuleBasedRouter)
    assert isinstance(build_router(OnnxE5Router), RuleBasedRouter)


def test_factory_auto_ignores_download_permission_without_artifacts(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTER_BACKEND", "auto")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))
    monkeypatch.setenv("ROUTER_ALLOW_DOWNLOAD", "1")

    class FakeOnnx:
        def __init__(self, **kwargs):
            raise AssertionError("auto without artifacts must not build ONNX")

    router = build_router(FakeOnnx, real_onnx_cls=FakeOnnx)
    assert isinstance(router, RuleBasedRouter)


def test_factory_auto_with_artifacts_uses_injected_onnx_without_network(
    monkeypatch, tmp_path
):
    for name in ("model_int8.onnx", "router_meta.json", "tokenizer.json"):
        (tmp_path / name).write_text("{}", encoding="utf-8")
    monkeypatch.setenv("ROUTER_BACKEND", "auto")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))

    class FakeOnnx:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id=DATA_EXPLORER,
                candidates=[DATA_EXPLORER],
                confidence=1.0,
                scores={DATA_EXPLORER: 1.0},
                reason="fake",
            )

    router = build_router(FakeOnnx, real_onnx_cls=FakeOnnx)
    assert isinstance(router, FakeOnnx)
    assert router.kwargs["hf_repo_id"] is None
    assert router.kwargs["artifact_dir"] == tmp_path


def test_factory_honours_explicit_test_router_injection(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTER_BACKEND", "auto")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))

    class InjectedRouter:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="manual_selection",
                app_id=None,
                candidates=[DATA_EXPLORER, PROJECT_PLANNER],
                confidence=0.0,
                scores={},
                reason="injected",
            )

    router = build_router(InjectedRouter)
    assert isinstance(router, InjectedRouter)


def test_factory_onnx_without_artifacts_raises_clear_error(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTER_BACKEND", "onnx")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))
    monkeypatch.delenv("ROUTER_ALLOW_DOWNLOAD", raising=False)

    with pytest.raises(RouterUnavailableError) as exc_info:
        build_router(OnnxE5Router)

    message = str(exc_info.value)
    assert str(tmp_path) in message
    assert "model_int8.onnx" in message
    assert "ROUTER_ALLOW_DOWNLOAD" in message
    assert "ROUTER_BACKEND=rule" in message


def test_factory_onnx_allows_download_only_when_enabled(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTER_BACKEND", "onnx")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))
    monkeypatch.setenv("ROUTER_ALLOW_DOWNLOAD", "true")

    class FakeOnnx:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id=DATA_EXPLORER,
                candidates=[DATA_EXPLORER],
                confidence=1.0,
                scores={DATA_EXPLORER: 1.0},
                reason="fake",
            )

    router = build_router(FakeOnnx, real_onnx_cls=FakeOnnx)
    assert isinstance(router, FakeOnnx)
    assert router.kwargs["hf_repo_id"] == DEFAULT_HF_REPO
    assert router.kwargs["artifact_dir"] == tmp_path


def test_factory_invalid_backend_is_rejected(monkeypatch):
    monkeypatch.setenv("ROUTER_BACKEND", "magic")
    with pytest.raises(ValueError, match="ROUTER_BACKEND"):
        build_router()


def test_lifespan_preserves_monkeypatched_router_override(monkeypatch, tmp_path):
    """Existing API tests replace main.OnnxE5Router and do not ship artifacts."""

    from fastapi.testclient import TestClient

    from backend import main

    monkeypatch.setenv("ROUTER_BACKEND", "auto")
    monkeypatch.setenv("ONNX_ARTIFACT_DIR", str(tmp_path))

    class InjectedRouter:
        model_version = "test-router-v1"

        def __init__(self, **kwargs):
            pass

        def route(self, query, has_dataset=False):
            return RouteOutcome(
                status="matched",
                app_id=DATA_EXPLORER,
                candidates=[DATA_EXPLORER],
                confidence=1.0,
                scores={DATA_EXPLORER: 1.0},
                reason="injected",
            )

    monkeypatch.setattr(main, "OnnxE5Router", InjectedRouter)

    with TestClient(main.app) as client:
        assert isinstance(main.app.state.router, InjectedRouter)
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json() == {"status": "ok", "router": "test-router-v1"}


def test_default_artifact_dir_points_inside_backend():
    assert DEFAULT_ARTIFACT_DIR.name == "e5_small_onnx_int8"
    assert DEFAULT_ARTIFACT_DIR.parent.name == "artifacts"
