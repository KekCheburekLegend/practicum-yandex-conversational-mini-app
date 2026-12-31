# Статус требований заказчика

Сверка `docs/customer_requirement.md` с текущим репозиторием. Дата: 2026-12-15.

Короткий вывод: **платформенный минимум MVP и три обязательных mini-app
реализованы**. Decision Matrix и Learning Map — stretch-приложения из
«Результата (продукте)» — по решению команды удалены из кодовой базы и не
входят в объём MVP: их manifest, заготовки и endpoint `/prepared` больше не
существуют.

## Платформенный минимум

| Требование | Статус | Где смотреть |
| --- | --- | --- |
| Текстовый чат, история и карточка запуска | Готово | `frontend/src/App.tsx`, `LaunchCard`, `HistoryPanel` |
| Manifest: intents, input/output schema, actions, версия | Готово | `manifests/`, `backend/registry` |
| ≥ 8 UI-примитивов renderer | Готово | `frontend/src/renderer/schema.ts`: text, card, table, chart, filter, input, form, timeline, graph, source-link |
| State handoff «чат → mini-app → чат» с версией | Готово | `backend/runtime`, `frontend/src/apps/MiniAppScaffold.tsx`, `tests/test_runtime_handoff.py` |
| Confirmation gate перед удалением, массовым изменением, экспортом | Готово | Research Board, Planner и Data Explorer: серверный confirmation gate с audit trail (`POST /sessions/{id}/actions`, `/confirmations/{id}`) |
| Inspect-панель: route, tool args, schema validation, результат | Готово | `InspectorDrawer` в `frontend/src/App.tsx`, `onInspect` во всех приложениях |
| Offline fixtures для трёх приложений | Готово | `fixtures/data-explorer`, `fixtures/project-planner`, `fixtures/research-board` |

## Обязательные mini-app

| Приложение | Статус | Что реализовано |
| --- | --- | --- |
| Research Board | Готово | Claims/sources/evidence/links, derived status, конфликты, фильтры, формы в модальных окнах, экспорт и handoff |
| Project Planner | Готово | Timeline и dependency graph, перетаскивание, критический путь, 3 размеченных конфликта, confirmation gate, audit, handoff |
| Data Explorer | Готово | CSV/JSON, фильтры, группировка, what-if, графики, серверные экспорт и сброс с подтверждением и аудитом, handoff |

Stretch-приложения Decision Matrix и Learning Map удалены из репозитория
вместе с платформенной заготовкой `/prepared`. Платформа расширяется без
правок ядра: `backend/<app>/plugin.py` и `frontend/src/apps/<app>/app.config.ts`
(см. `docs/extending-mini-apps.md`).

## Критерии приёмки

| Критерий | Статус | Доказательство / пробел |
| --- | --- | --- |
| Единый registry/runtime запускает три приложения | Готово | `backend/registry`, `tests/test_registry.py`, `frontend/src/App.tsx` |
| ≥ 90 размеченных запросов, ≥ 90% accuracy | Готово по корпусу | `evaluator/routing_cases.json`: 96 decisive + 10 safety; `tests/test_router.py` — 32 запроса на приложение; `scripts/evaluate.py` считает accuracy |
| Неизвестный запрос не запускает изменяющую операцию | Готово | safety-кейсы в evaluator, `manual_selection`/`chat` |
| Renderer принимает только versioned schema и отклоняет невалидные props | Готово | Ajv-валидация в `frontend/src/renderer/schema.ts`, тесты renderer |
| Два E2E-сценария на каждое приложение | Готово | `tests/test_runtime_integration.py` (route → launch → изменение → handoff → история для каждого приложения), `tests/test_chat_context.py`, `tests/test_plugins.py`; ручной визуальный чек-лист остаётся в `docs/mvp-runbook.md` |
| Planner пересчитывает ≥ 3 размеченных конфликта | Готово | `deadline-conflict`, `cycle-conflict`, `overlap-conflict` + `.expected.json`, `docs/project-planner-fixtures.md` |
| Data Explorer воспроизводимо применяет фильтр и what-if | Готово | `tests/test_data_explorer.py`, `frontend/src/apps/data-explorer/schema.test.ts` |
| Research Board выявляет утверждение без evidence | Готово | `assessBoard`, фильтр «Без источников», `tests/test_research_board.py` |
| Подтверждение и audit trail для критических операций | Готово | Planner audit API/UI; Research Board confirmation; Data Explorer confirmation gate и audit API/UI для export/reset |
| Evaluator: routing, schema, state round-trip, 6 сценариев | Готово, добавлен в CI | `scripts/evaluate.py`, `.github/workflows/ci.yml` |
| Явный дисклеймер про ChatGPT/OpenAI | Готово | `README.md`, экран приложения |

## Что осталось сделать

Открытых пунктов по критериям приёмки MVP нет. Дальнейшие шаги продуктового
развития (не блокируют приёмку):

1. **Новые mini-app** — добавляются через `backend/<app>/plugin.py` и
   `frontend/src/apps/<app>/`, без правок `main.py`, `registry.ts` и `App.tsx`
   (`docs/extending-mini-apps.md`).
2. **Горизонтальное масштабирование rate limit** — текущий лимит
   `AI_RATE_LIMIT_PER_MINUTE` хранится в памяти воркера; для нескольких
   инстансов нужен Redis за тем же интерфейсом `enforce_ai_rate_limit`.

## Изменения интерфейса в этой итерации

- Один ассистент вместо двух кнопок «Компаньон» и «Чат». Тот же диалог видит
  все сессии mini-app диалога (приложение, версию, статус, состояние),
  принимает файлы (CSV/TSV/JSON/MD/TXT/LOG) и переключается между режимами
  «Спросить» и «Изменить». Оба режима идут через `POST /api/v1/assistant`:
  маршрутизатор работает всегда, а в режиме «Изменить» действие выполняется в
  приложении, которое он выбрал, — не в открытой вкладке. Навигационные
  команды («открой Planner», «переключись на доску») и «новая сессия»
  обрабатываются оболочкой без вызова модели. Если сессии ещё нет, показывается
  карточка запуска, а не отказ агента. Confirmation gate и audit сохраняются.
- Состояние mini-app для ответа читает сервер: он загружает все сессии
  диалога с проверкой владельца, а `context` (`app_id`, `session_id`,
  `state_version`) указывает лишь открытую вкладку. Маршрут возвращает
  `session_id`, поэтому повторный запрос открывает существующую сессию нужного
  приложения. Явное «новая сессия» (фразой или кнопкой «Новая сессия»)
  возвращает `session_id: null`: чат открывает экран запуска приложения и не
  переоткрывает старую сессию, не тратя вызов модели. То же намерение
  перехватывает режим «Изменить»: `/agents/collaborate` отвечает
  `status: "new_session"`, не вызывая агента. Вложения ограничены
  256 КБ на файл и передаются модели как недоверенные данные.
- Первый вход больше не перекрывает рабочую область модальным туром: чат
  открывается один раз на браузер, а пустой диалог показывает три стартовых
  сценария с кнопками «Открыть» и подсказкой про вложения.
- Общий `FormModal` для всех форм редактирования: Research Board, Project
  Planner и Data Explorer. Escape и клик по фону закрывают окно, Tab остаётся
  внутри, фокус возвращается на кнопку-источник, ошибки сохранения видны в
  самом окне.
- Вторичные действия убраны в меню «Действия»/«Ещё»; на экране остаются
  основные действия и «Отчёт». Тулбары всех трёх приложений стоят над
  содержимым, поэтому «Отчёт» и меню видны без прокрутки; выпадающие списки
  раскрываются внутрь панели и не обрезаются.
- В графе Project Planner кнопки «+ Задача», «+ Связь», «− Связь» видны и без
  полноэкранного режима.
- Убраны дубли кнопок: добавление задач/связей в Planner, What-If в Data
  Explorer (панель What-If уже есть на канвасе), повторные панели форм.
- Результаты экспорта и аудита Planner открываются в модальных окнах, а не
  растягивают страницу.
