# Router: backends, factory и офлайн-поведение

Маршрутизатор превращает запрос пользователя в приложение Registry либо в
безопасный ручной выбор. Контракт не зависит от конкретной модели: API и
runtime работают с `RouterProtocol`, а реализацию выбирает фабрика.

## Компоненты

| Модуль | Назначение |
| --- | --- |
| `backend/router/protocol.py` | `RouteOutcome` и runtime-checkable `RouterProtocol.route(query, has_dataset=False)`. |
| `backend/router/neural.py` | `OnnxE5Router`: ONNX INT8 E5-классификатор, порог, margin и dataset boost. `RouteOutcome` реэкспортируется для совместимости. |
| `backend/router/rule_based.py` | `RuleBasedRouter`: детерминированные keyword/regex-правила по intents Registry, без сети, модели и БД. |
| `backend/router/factory.py` | `build_router(onnx_cls=None)`: выбор backend по переменным окружения и безопасная инициализация. |

`RouteOutcome` всегда содержит `status`, `app_id`, `candidates`, `confidence`,
`scores` (включая `unknown`), `reason` и `model_version`.

- `status="matched"` — выбран один инструмент, `candidates=[app_id]`.
- `status="manual_selection"` — уверенности недостаточно: `app_id=None`, в
  `candidates` два приложения; приложение не запускается и изменяющие
  действия не выполняются.
- `status="chat"` — запрос не требует mini-app (обычный разговор, справка,
  off-topic): `app_id=None`, `candidates=[]`, chat shell отвечает текстом.
  Неизвестный запрос по-прежнему не запускает изменяющую операцию.

## Backends

### `rule` — офлайн-базовый уровень

`RuleBasedRouter` использует группы правил, соответствующие intents манифестов:

- Data Explorer: загрузка CSV/JSON, анализ датасета, фильтры и группировки,
  сводки/статистика, дашборды и what-if;
- Project Planner: расписание, задачи, зависимости, дедлайны, конфликты,
  массовый перенос и ресурсы;
- Research Board: утверждения, источники, evidence, противоречия, доска и
  фактчекинг.

Каждая сработавшая группа добавляет фиксированный вес; softmax превращает
веса в scores. Далее применяются те же правила, что и у ONNX-роутера:
`unknown` учитывается в scores, порог `ROUTER_THRESHOLD` (по умолчанию `0.65`),
margin `ROUTER_MARGIN` (по умолчанию `0.15`), а `has_dataset=True` добавляет
Data Explorer `+0.15` с последующей нормализацией. `model_version` равен
`rule-based-v1`.

### `onnx` — нейросетевой роутер

`OnnxE5Router` требует полный локальный комплект:

```
ONNX_ARTIFACT_DIR/
  model_int8.onnx
  router_meta.json
  tokenizer.json
```

Файлы ищутся рекурсивно. Если комплект неполный, backend `onnx` завершается
понятной ошибкой `RouterUnavailableError`, пока не разрешена загрузка.

### `auto` — безопасный выбор по умолчанию

`auto` использует ONNX только тогда, когда все три артефакта уже лежат в
`ONNX_ARTIFACT_DIR`. Во всех остальных случаях возвращается `RuleBasedRouter`.
`auto` не обращается к сети и не скачивает модель, даже если
`ROUTER_ALLOW_DOWNLOAD=1`: для загрузки нужно явно выбрать
`ROUTER_BACKEND=onnx`.

## Переменные окружения

| Переменная | По умолчанию | Действие |
| --- | --- | --- |
| `ROUTER_BACKEND` | `auto` | `auto`, `onnx` или `rule`. Недопустимое значение даёт `ValueError`. |
| `ONNX_ARTIFACT_DIR` | `backend/artifacts/e5_small_onnx_int8` | Каталог локальных артефактов ONNX. |
| `ROUTER_ALLOW_DOWNLOAD` | `false` | Разрешает Hugging Face download только для `ROUTER_BACKEND=onnx`. |
| `HF_ROUTER_REPO` | опубликованный repo модели | Repo ID для download в режиме `onnx`. |
| `ROUTER_THRESHOLD` | `0.65` | Минимальная уверенность для автоматического выбора. |
| `ROUTER_MARGIN` | `0.15` | Минимальный отрыв лидера от второго кандидата. |

Примеры:

```powershell
# Полностью офлайн, без модели
$env:ROUTER_BACKEND = "rule"

# Локальная ONNX-модель, сеть не нужна
$env:ROUTER_BACKEND = "onnx"
$env:ROUTER_ALLOW_DOWNLOAD = "false"
$env:ONNX_ARTIFACT_DIR = "backend/artifacts/e5_small_onnx_int8"

# Явная загрузка модели из Hugging Face
$env:ROUTER_BACKEND = "onnx"
$env:ROUTER_ALLOW_DOWNLOAD = "true"
```

## Интеграция с приложением

Lifespan в `backend/main.py` вызывает `build_router(OnnxE5Router)`. Передача
класса сохраняет существующий тестовый шов: если тест подменил
`main.OnnxE5Router` на собственную реализацию, фабрика считает её явной
инъекцией и создаёт без проверки артефактов. Это единственное исключение из
проверок; production-путь всегда проходит через `auto`/`onnx`/`rule`.
`/health` показывает фактический `model_version` активного роутера.

## Контроль точности

`tests/test_router.py` содержит контрольный набор из 96 размеченных запросов:
по 32 на каждое приложение, на русском и английском. Отдельно проверяются
10 неоднозначных/неизвестных запросов: они обязаны не запускать приложение —
вернуть `manual_selection` с двумя кандидатами либо `chat` без кандидатов.
Тест требует accuracy не ниже `0.90`; текущий rule-based baseline проходит
набор без ошибок. Тот же набор используется офлайн-evaluator'ом:
`python scripts/evaluate.py` ([evaluator.md](evaluator.md)).

Тесты не требуют PostgreSQL, ONNX-артефактов или сети. Проверки фабрики
подменяют `snapshot_download` на функцию, которая падает при вызове, и тем
самым фиксируют офлайн-гарантию `auto`.
