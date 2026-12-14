# Data Explorer: серверный модуль

Модуль реализует загрузку одного учебного CSV или JSON на сессию, проверку, начальную UI-схему, сохранение версий конфигурации и структурированный итог для передачи в чат. Интерактивный интерфейс и пересчёт в браузере относятся к отдельной задаче фронтенда.

## Запуск

Требуется Python 3.11+. Из корня репозитория:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend/requirements.txt
Copy-Item .env.example .env
docker compose up -d --wait postgres
python -m alembic -c backend/alembic.ini upgrade head
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Если `.env` уже настроен, используйте его. По умолчанию `USE_S3=false`, поэтому исходные байты хранятся в PostgreSQL и S3 не требуется. Для дополнительного объектного хранилища RustFS запустите профиль и включите S3 в `.env`:

```powershell
docker compose --profile object-storage up -d --wait
# В .env: USE_S3=true
```

В Swagger на `http://127.0.0.1:8000/docs` есть группа **Data Explorer**. По умолчанию `ROUTER_BACKEND=auto`: сервер запускается без сети и использует офлайн-роутер, если в `ONNX_ARTIFACT_DIR` нет полного комплекта артефактов. ONNX включается автоматически только при наличии `model_int8.onnx`, `router_meta.json` и `tokenizer.json`; для явной загрузки из `HF_ROUTER_REPO` задайте `ROUTER_BACKEND=onnx` и `ROUTER_ALLOW_DOWNLOAD=true`. Подробности — в [router.md](router.md).

Для интеграционных тестов направьте `POSTGRES_*` в отдельную тестовую базу, примените миграции, установите `requirements-dev.txt` и выполните `$env:EXPLORER_INTEGRATION_TESTS = '1'`, затем `python -m pytest -q`. Тесты используют общий FastAPI и PostgreSQL, а предсказание ONNX заменяют фиксированным результатом.

## Загрузка и форматы

<<<<<<< HEAD
`POST /api/data-explorer/sessions` принимает ровно один источник данных:

- multipart-поле `file` — основной контракт;
- **сырые байты** в теле запроса вместе с `?filename=sales.csv` — совместимый контракт;
- `?fixture=sales.csv` или `?fixture=sales.json` с пустым телом — демонстрационные данные.

Комбинации `file`+`filename`, `file`+`fixture` и `filename`+`fixture` отклоняются с `422`. Необязательный `conversation_id` из ответа `/api/v1/chat/route` открывает приложение в существующем диалоге; без него сервер создаёт новый диалог для текущего пользователя.

Multipart-загрузка:

```powershell
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/v1/auth/guest" -WebSession $session
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/data-explorer/sessions" -Form @{ file = Get-Item "fixtures/data-explorer/sales.csv" } -WebSession $session
```

Совместимая загрузка сырым телом:

```powershell
=======
`POST /api/data-explorer/sessions?filename=sales.csv` принимает **сырые байты файла** в теле запроса. Для доступа войдите или зарегистрируйтесь. Передайте `conversation_id` из ответа `/api/v1/chat/route`, чтобы открыть приложение в существующем диалоге. Без него сервер создаёт новый диалог для текущего пользователя.

```powershell
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$body = @{ username = "student1"; display_name = "Студент"; password = "secret123" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/v1/auth/register" -Body $body -ContentType "application/json" -WebSession $session
>>>>>>> dev
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/data-explorer/sessions?filename=sales.csv" -InFile "fixtures/data-explorer/sales.csv" -ContentType "application/octet-stream" -WebSession $session
```

Для fixture:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/data-explorer/sessions?fixture=sales.csv" -WebSession $session
```

- UTF-8, необязательный BOM; CSV с запятой и заголовками или JSON-массив объектов с одинаковыми полями. Имя файла — не более 255 символов.
- Не более 1 000 000 байт, 5000 строк и 50 колонок; имена от 1 до 100 символов без пробелов по краям, значения строк до 10 000 символов. Вложенные значения и повторные имена отклоняются.
- CSV: пустое поле превращается в `null`; канонические числа без пробелов преобразуются в числа, идентификаторы с ведущими нулями остаются строками. JSON сохраняет типы скалярных значений. Целые числа ограничены безопасным диапазоном JavaScript (`±(2^53−1)`), NaN и бесконечности запрещены.
- Неподдерживаемое расширение или недопустимый `Content-Type` multipart-файла возвращают `415`, файл сверх лимита — `413`, пустой или иначе некорректный файл — `422`. Для совместимого raw-body контракта `Content-Type` заголовка не проверяется. Исходные байты сохраняются без изменений, хэш SHA-256 вычисляется по ним.

## Работа с состоянием

Создание и чтение возвращают `state` (versioned state envelope), `data` (валидированные колонки и строки) и `ui_schema`. В `state.payload` находятся идентификация исходного файла и версия алгоритма, конфигурация и агрегаты.

| Запрос | Назначение |
| --- | --- |
| `POST /api/data-explorer/sessions` | Создать сессию из multipart `file`, raw body + `filename` или `fixture`; необязательный `conversation_id`. |
| `GET /api/data-explorer/sessions/{id}` | Последняя версия. `?version=1` возвращает сохранённую предыдущую версию. |
| `PUT /api/data-explorer/sessions/{id}` | Сохранить конфигурацию с `expected_version`; устаревшая версия возвращает `409` без перезаписи. |
| `GET /api/data-explorer/sessions/{id}/handoff?version=2` | Вернуть только envelope и структурированный итог указанной версии для передачи общему runtime. |

Пример тела `PUT`:

```json
{
  "expected_version": 1,
  "configuration": {
    "filters": [{"column": "category", "operator": "eq", "value": "книги"}],
    "group_by": "category",
    "what_if": {"column": "amount", "operation": "multiply", "value": 1.1}
  }
}
```

Поддерживаются фильтры `eq`, `contains` (без учёта регистра), `gte`, `lte`. Числовые сравнения и what-if требуют числовой колонки; `contains` — строковой. Фильтры применяются к исходным значениям, затем выполняются what-if и группировка. Значения `null` не участвуют в суммах, количество включает все прошедшие фильтр строки. Сервер возвращает количество, суммы и группы; суммы округляются до шести знаков после запятой. Приложение принимает необязательное поле `client_aggregates`, но не доверяет ему: для сохранённого итога агрегаты вычисляются на сервере из исходных данных и конфигурации. Браузер и сервер должны использовать согласованные правила и тестовые примеры.

## Границы интеграции

- Исходные байты и разобранные данные хранятся в общей таблице PostgreSQL `datasets`, сессии и версии — в `app_sessions` и `state_versions`. Старые локальные SQLite-файлы не импортируются автоматически.
- `ui_schema` следует предварительному контракту с `schema_version`, `app_id`, `nodes` и шестью разрешёнными компонентами; его модель Pydantic проверяет типы и поля. Общая JSON Schema/Ajv-схема renderer ещё не утверждена, совместимость с ней предстоит проверить при интеграции.
- Handoff возвращает данные через API. Запись результата в историю Chat Shell относится к общему Runtime по issue #22. Все ручки проверяют текущего пользователя и доступ к диалогу.
- Выгрузка исходного файла, экспорт и массовые изменения не реализованы. После изменения версии алгоритма или формата состояния необходима явная миграция: модуль откажет в изменении старой сессии, но сохранённые версии остаются доступны для чтения.
