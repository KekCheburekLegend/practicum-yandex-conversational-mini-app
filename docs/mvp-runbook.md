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
# backend unit + integration (нужен PostgreSQL)
$env:POSTGRES_HOST="127.0.0.1"
$env:EXPLORER_INTEGRATION_TESTS="1"
$env:PLANNER_INTEGRATION_TESTS="1"
$env:RESEARCH_BOARD_INTEGRATION_TESTS="1"
$env:RUNTIME_INTEGRATION_TESTS="1"
python -m pytest -q

# frontend
cd frontend
npm test
npm run build
```

CI-workflow: `.github/workflows/ci.yml` (PostgreSQL service + frontend tests/build).

## 5. Ручной сценарий

<<<<<<< HEAD
1. Открыть Chat Shell — гостевая сессия создаётся автоматически.
=======
1. Открыть Chat Shell и войти (или зарегистрироваться) под тестовым пользователем.
>>>>>>> dev
2. Отправить запрос, например «Посчитать продажи» или «Спланировать релиз».
3. Запустить mini-app из карточки/вкладки:
   - Data Explorer: файл `.csv/.json` или фикстуры `sales.csv` / `sales.json`.
   - Project Planner: фикстуры `web-release`, `sprint-clean`, `deadline-conflict`,
     `cycle-conflict`, `overlap-conflict`.
   - Research Board: фикстура `urban-trees`.
4. Изменить состояние, вернуть итог в чат кнопкой «Вернуть итог в чат».
5. Inspect показывает маршрут, валидацию схемы и последнее действие.

## 6. Частые проблемы

- **Долгий первый запрос к БД на Windows.** Используйте `POSTGRES_HOST=127.0.0.1`,
  чтобы не ждать IPv6-таймаут для `localhost`.
- **401/403 в браузере.** Убедитесь, что frontend открыт с `127.0.0.1` или
  `localhost` из `FRONTEND_ORIGINS`; cookie HttpOnly передаётся с `credentials: include`.
- **500 при загрузке файла.** Проверьте `USE_S3`: при `true` должен быть запущен
  RustFS (`docker compose --profile object-storage up -d --wait`).
- **Пустые/невалидные UI-схемы.** Откройте Inspect; контракт проверяется Ajv до рендера.
