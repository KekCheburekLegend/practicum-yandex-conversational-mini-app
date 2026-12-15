# Статус требований заказчика

Сверка `docs/customer_requirement.md` с текущим репозиторием. Дата: 2026-12-15.

Короткий вывод: **платформенный минимум MVP и три обязательных mini-app
реализованы**. Открыты только два stretch-приложения (Decision Matrix и
Learning Map); они не входят в критерии приёмки MVP, но перечислены в
«Результате (продукте)».

## Платформенный минимум

| Требование | Статус | Где смотреть |
| --- | --- | --- |
| Текстовый чат, история и карточка запуска | Готово | `frontend/src/App.tsx`, `LaunchCard`, `HistoryPanel` |
| Manifest: intents, input/output schema, actions, версия | Готово | `manifests/`, `backend/registry` |
| ≥ 8 UI-примитивов renderer | Готово | `frontend/src/renderer/schema.ts`: text, card, table, chart, filter, input, form, timeline, graph, source-link |
| State handoff «чат → mini-app → чат» с версией | Готово | `backend/runtime`, `frontend/src/apps/MiniAppScaffold.tsx`, `tests/test_runtime_handoff.py` |
| Confirmation gate перед удалением, массовым изменением, экспортом | Готово | Research Board и Planner: серверный gate; Data Explorer: диалог подтверждения экспорта |
| Inspect-панель: route, tool args, schema validation, результат | Готово | `InspectorDrawer` в `frontend/src/App.tsx`, `onInspect` во всех приложениях |
| Offline fixtures для трёх приложений | Готово | `fixtures/data-explorer`, `fixtures/project-planner`, `fixtures/research-board` |

## Обязательные mini-app

| Приложение | Статус | Что реализовано |
| --- | --- | --- |
| Research Board | Готово | Claims/sources/evidence/links, derived status, конфликты, фильтры, формы в модальных окнах, экспорт и handoff |
| Project Planner | Готово | Timeline и dependency graph, перетаскивание, критический путь, 3 размеченных конфликта, confirmation gate, audit, handoff |
| Data Explorer | Готово | CSV/JSON, фильтры, группировка, вычисляемые колонки, what-if, графики, экспорт с подтверждением, handoff |

## Stretch mini-app

| Приложение | Статус | Комментарий |
| --- | --- | --- |
| Decision Matrix | **Не реализовано** | Нужен manifest, registry entry, schema/движок весов и экран. В критерии приёмки MVP не входит. |
| Learning Map | **Не реализовано** | Нужен разбор документа, карта понятий, карточки и quiz со ссылками на фрагменты. В критерии приёмки MVP не входит. |

## Критерии приёмки

| Критерий | Статус | Доказательство / пробел |
| --- | --- | --- |
| Единый registry/runtime запускает три приложения | Готово | `backend/registry`, `tests/test_registry.py`, `frontend/src/App.tsx` |
| ≥ 90 размеченных запросов, ≥ 90% accuracy | Готово по корпусу | `evaluator/routing_cases.json`: 96 decisive + 10 safety; `tests/test_router.py` — 32 запроса на приложение; `scripts/evaluate.py` считает accuracy |
| Неизвестный запрос не запускает изменяющую операцию | Готово | safety-кейсы в evaluator, `manual_selection`/`chat` |
| Renderer принимает только versioned schema и отклоняет невалидные props | Готово | Ajv-валидация в `frontend/src/renderer/schema.ts`, тесты renderer |
| Два E2E-сценария на каждое приложение | Готово как ручной чек-лист | `docs/mvp-runbook.md`, раздел «Приёмочные E2E-сценарии»; автоматизированы частично (backend/frontend тесты + evaluator) |
| Planner пересчитывает ≥ 3 размеченных конфликта | Готово | `deadline-conflict`, `cycle-conflict`, `overlap-conflict` + `.expected.json`, `docs/project-planner-fixtures.md` |
| Data Explorer воспроизводимо применяет фильтр и what-if | Готово | `tests/test_data_explorer.py`, `frontend/src/apps/data-explorer/schema.test.ts` |
| Research Board выявляет утверждение без evidence | Готово | `assessBoard`, фильтр «Без источников», `tests/test_research_board.py` |
| Подтверждение и audit trail для критических операций | Готово | Planner audit API/UI; Research Board confirmation; Data Explorer confirmation экспорта |
| Evaluator: routing, schema, state round-trip, 6 сценариев | Готово, добавлен в CI | `scripts/evaluate.py`, `.github/workflows/ci.yml` |
| Явный дисклеймер про ChatGPT/OpenAI | Готово | `README.md`, экран приложения |

## Что осталось сделать

1. **Decision Matrix** — stretch-app: manifest, registry, движок весов и
   чувствительности, история изменений, handoff.
2. **Learning Map** — stretch-app: загрузка учебного документа, карта понятий,
   карточки и quiz с привязкой к фрагментам.
3. **Автоматизировать два E2E-сценария на приложение** (сейчас они описаны как
   ручной чек-лист; backend/frontend тесты покрывают отдельные шаги).
4. **Прогнать evaluator в чистом окружении** (`python scripts/evaluate.py`) —
   локально не хватало `pydantic`; в CI шаг добавлен и использует
   `requirements-dev.txt`.

## Изменения интерфейса в этой итерации

- Один ассистент вместо двух кнопок «Компаньон» и «Чат». Тот же диалог видит
  открытую сессию mini-app (приложение, версию, вид), принимает файлы
  (CSV/TSV/JSON/MD/TXT/LOG) и переключается между режимами «Спросить» и
  «Изменить». В режиме «Изменить» запрос уходит в `POST
  /api/v1/agents/collaborate`, поэтому confirmation gate и audit сохраняются.
- Состояние mini-app для ответа читает сервер по `context` (`app_id`,
  `session_id`, `state_version`) с проверкой владельца диалога. Вложения
  ограничены 256 КБ на файл и передаются модели как недоверенные данные.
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
