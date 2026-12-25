# MVP runbook

Краткая инструкция для локального запуска Chat Shell, трёх mini-app и общего runtime.

## 1. Требования

- Python 3.11+ (проверено на 3.13)
- Node.js 22.22+ (для Vitest 5)
- Docker Desktop / Docker Compose
- PostgreSQL 16 (поднимается через compose)

## 2. Backend

Из корня репозитория:

```powershell
Copy-Item .env.example .env
docker compose up -d --wait postgres
python -m alembic -c backend/alembic.ini upgrade head
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

По умолчанию S3 выключен (`USE_S3=false`), исходные файлы хранятся в PostgreSQL.
Если нужен RustFS:

```powershell
docker compose --profile object-storage up -d --wait
# затем в .env: USE_S3=true
```

Swagger: <http://127.0.0.1:8000/docs>.

### Router

- `ROUTER_BACKEND=auto` — ONNX только если артефакты уже лежат локально, иначе rule-based fallback.
- `ROUTER_BACKEND=rule` — полностью офлайн, без скачивания модели.
- `ROUTER_BACKEND=onnx` — требует артефакты; скачивание с Hugging Face разрешается только при `ROUTER_ALLOW_DOWNLOAD=true`.
- `ROUTER_ALLOW_DOWNLOAD` по умолчанию `false`.

## 3. Frontend

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Откройте <http://127.0.0.1:5173>. Пустой `VITE_API_BASE_URL` использует Vite-proxy
`/api -> http://127.0.0.1:8000`; можно указать абсолютный URL.

## 4. Проверка

```powershell
# backend: unit + integration (нужен PostgreSQL и aiosqlite из requirements-dev.txt)
python -m pip install -r requirements-dev.txt
$env:POSTGRES_HOST="127.0.0.1"
$env:EXPLORER_INTEGRATION_TESTS="1"
$env:PLANNER_INTEGRATION_TESTS="1"
$env:RESEARCH_BOARD_INTEGRATION_TESTS="1"
$env:RUNTIME_INTEGRATION_TESTS="1"
$env:ASSISTANT_INTEGRATION_TESTS="1"
python -m pytest -q

# frontend
cd frontend
npm test
npm run build
python ../scripts/evaluate.py
```

CI-workflow `.github/workflows/ci.yml` запускает тот же backend-набор на
PostgreSQL 16, evaluator и frontend-тесты/сборку. Локально полный набор
backend-тестов (202 теста) проверен на одноразовой БД с миграциями.

## 5. Автоматизированные E2E

Приёмочные сценарии не полагаются на ручной чек-лист:

| Сценарий | Тест |
| --- | --- |
| Chat → route → launch → изменение → handoff → история (все три приложения) | `tests/test_runtime_integration.py::test_*_handoff_persists_domain_result` |
| Открытая сессия + вложения + долгий ответ модели, затем следующий ход | `tests/test_runtime_integration.py::test_chat_turn_resolves_open_session_and_attachments_on_a_slow_provider`, `tests/test_chat_context.py` |
| Manual selection переиспользует исходный ход | `tests/test_chat_turn.py` |
| Удаление диалога и монтирование `/api/v1/conversations/{id}` | `tests/test_runtime_integration.py::test_delete_conversation_removes_it` |
| Confirmation gate, экспорт и audit | `tests/test_research_board.py::test_integrated_api_confirmation_export_and_audit`, `tests/test_project_planner_integration.py` |
| Discovery плагинов и монтирование всех router'ов | `tests/test_plugins.py` |

## 6. Ручной UI-smoke

Эти шаги проверяют только визуальную часть; логика уже покрыта тестами выше.

1. Открыть Chat Shell — гостевая сессия создаётся автоматически; для проверки истории можно войти под тестовым пользователем.
2. Отправить запрос, например «Посчитать продажи» или «Спланировать релиз».
3. Запустить mini-app из карточки/вкладки:
   - Data Explorer: файл `.csv/.json` или фикстуры `sales.csv` / `sales.json`.
   - Project Planner: фикстуры `web-release`, `sprint-clean`, `deadline-conflict`,
     `cycle-conflict`, `overlap-conflict`.
   - Research Board: фикстура `urban-trees`.
4. Изменить состояние, вернуть итог в чат кнопкой «Вернуть итог в чат».
5. Inspect показывает маршрут, валидацию схемы и последнее действие.

## 7. Ручная визуальная проверка сценариев

Каждый сценарий проходит через один runtime: запрос в чате → route → mini-app →
изменение с подтверждением при необходимости → структурированный итог в чате.
Inspect на каждом шаге показывает route, tool arguments, результат валидации
схемы и последнее действие.

### Research Board

1. **Противоречие.** Открыть фикстуру `urban-trees`, нажать «Оспорить» у
   утверждения `summer-heat`, добавить доказательство и убедиться, что статус
   стал «есть противоречие», а «Отчёт» перечислил открытый конфликт. Вернуть
   итог в чат: сводка содержит число claims/sources и открытых противоречий.
2. **Утверждение без источника.** Отфильтровать «Без источников», открыть
   «В форме» у такого утверждения, добавить источник через «+ Источник» и
   связать его кнопкой «Подтвердить». Проверить, что счётчик `VERIFIED`
   вырос, а утверждение исчезло из фильтра «Без источников».
3. **Формы поверх полноэкранного канваса.** Открыть «Граф», нажать
   «На весь экран» и «+ Утверждение»: форма появляется поверх канваса,
   Escape закрывает только форму, а канвас остаётся открытым.

### Project Planner

1. **Критический путь.** Запустить `web-release`, открыть «Граф», дважды
   кликнуть задачу, увеличить длительность на 2 дня и сохранить. Критический
   путь и дата дедлайна пересчитываются, конфликт `deadline_overrun` виден в
   «Отчёте», а подтверждённая операция попадает в «Аудит».
2. **Удаление связи.** В «Плане» нажать `− Связь`, выбрать зависимость и
   подтвердить удаление в Confirmation Gate. Задача перестаёт быть потомком,
   критический путь пересчитан; «Итог в чат» возвращает новый порядок задач.

### Data Explorer

1. **Фильтр + what-if.** Загрузить `sales.csv`, открыть «Категория», выбрать
   `книги`, затем в What-If Sandbox умножить `amount` на 2 и нажать
   «Применить сценарий». Таблица, сумма и график «до/после» совпадают,
   исходные строки не меняются.
2. **Вычисляемая колонка.** Нажать «+ Вычисляемая», добавить колонку
   `amount_x2 = amount * 2`, применить фильтр и вернуть итог в чат. В итоге
   есть имя файла, версия, фильтры, группировка и агрегаты; экспорт снимка
   требует подтверждения.

## 8. Частые проблемы

- **Долгий первый запрос к БД на Windows.** Используйте `POSTGRES_HOST=127.0.0.1`,
  чтобы не ждать IPv6-таймаут для `localhost`.
- **401/403 в браузере.** Убедитесь, что frontend открыт с `127.0.0.1` или
  `localhost` из `FRONTEND_ORIGINS`; cookie HttpOnly передаётся с `credentials: include`.
- **500 при загрузке файла.** Проверьте `USE_S3`: при `true` должен быть запущен
  RustFS (`docker compose --profile object-storage up -d --wait`).
- **Пустые/невалидные UI-схемы.** Откройте Inspect; контракт проверяется Ajv до рендера.
