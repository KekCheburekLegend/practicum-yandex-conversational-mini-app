# Интеграция с ИИ

> **Дисклеймер.** Платформа не является ChatGPT App и не требует интеграции
> с ChatGPT, OpenAI или Яндекс Диалогами. Всё описанное ниже — опциональный,
> заменяемый ИИ-слой. Без ключа и без `AI_ENABLED=true` приложение работает
> в детерминированном режиме, а mini-app остаются доступны вручную. Проверки
> в репозитории не обращаются к платным API и не требуют реального ключа.

Модуль добавляет **ИИ-соавтора mini-app** — `POST /api/v1/agents/collaborate`.
Модель предлагает операции через function/tool calling по манифесту приложения,
а сервер применяет их через существующие API Research Board, Project Planner
и Data Explorer. Критические операции по-прежнему проходят confirmation gate.
Тот же диалог в интерфейсе работает и как обычный ассистент: `POST
/api/v1/chat/route` принимает вопрос, вложения и ссылку на открытую сессию
mini-app (см. раздел «Единый ассистент»).

Интеграция не обязательна для базовой работы платформы: без ключа она отключается,
а приложение продолжает работать через детерминированный router и ручной режим.

ИИ-слой не заменяет Registry и router. Манифесты приложений остаются в
`backend/registry`, а схемы действий для tool calling строятся из тех же
Pydantic-моделей, которые валидируют API mini-app (`backend/registry/actions.py`).
Поэтому модель не может предложить действие, которого нет в контракте
приложения.

## Настройка

Скопируйте `.env.example` в `.env` и заполните значения.

```dotenv
AI_ENABLED=true
OPENAI_API_KEY=sk-...
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
OPENAI_TEMPERATURE=0.2
OPENAI_MAX_TOKENS=1200
OPENAI_TIMEOUT_SECONDS=30
OPENAI_MAX_RETRIES=2
AI_MAX_HISTORY_MESSAGES=20
```

Для локального OpenAI-совместимого сервера ключ можно не задавать:

```dotenv
AI_ENABLED=true
OPENAI_BASE_URL=http://127.0.0.1:11434/v1
OPENAI_MODEL=llama3.1
```

Для официального OpenAI API `OPENAI_API_KEY` обязателен. Ключ не попадает
в ответы, UI-схемы и журналы.

### Z.ai и GLM-4.7-Flash

Z.ai предоставляет OpenAI-совместимый API, поэтому официальный SDK работает
без изменений кода — достаточно поменять `base_url`, ключ и модель:

```dotenv
AI_ENABLED=true
OPENAI_API_KEY=<ключ Z.ai>
OPENAI_BASE_URL=https://api.z.ai/api/paas/v4
OPENAI_MODEL=glm-4.7-flash
AI_EXTRA_BODY={"thinking": {"type": "disabled"}}
```

Важно: `base_url` — именно `https://api.z.ai/api/paas/v4`, а не `https://z.ai`.
Для ИИ-соавтора через `AGENT_PROVIDER=api` задайте те же значения:

```dotenv
AGENT_API_BASE_URL=https://api.z.ai/api/paas/v4
AGENT_API_MODEL=glm-4.7-flash
AGENT_API_EXTRA_BODY={"thinking": {"type": "disabled"}}
AGENT_API_TIMEOUT_SECONDS=60
```

`AGENT_API_TIMEOUT_SECONDS` ограничивает ожидание ответа провайдера
(по умолчанию 60 с). Если агент возвращает `504`, провайдер не ответил за это
время: отключите thinking, уменьшите объём состояния или увеличьте таймаут.
Для `AGENT_PROVIDER=openai-sdk` то же самое делает `OPENAI_TIMEOUT_SECONDS`.

`glm-4.7-flash` — reasoning-модель: без отключения thinking она может потратить
весь лимит `OPENAI_MAX_TOKENS` на размышления и вернуть пустой `content`.
`AI_EXTRA_BODY` передаётся в каждый запрос и отключает этот режим. Если нужен
thinking, уберите `AI_EXTRA_BODY` и увеличьте `OPENAI_MAX_TOKENS`.

Проверка обычного ответа, tool calling и SSE-стрима:

```powershell
$env:PYTHONUTF8 = "1"
@'
import asyncio, os
from dotenv import load_dotenv
from openai import AsyncOpenAI

load_dotenv(".env")
client = AsyncOpenAI(
    api_key=os.environ["OPENAI_API_KEY"],
    base_url="https://api.z.ai/api/paas/v4",
)

async def main():
    completion = await client.chat.completions.create(
        model="glm-4.7-flash",
        messages=[{"role": "user", "content": "Reply with one word: works?"}],
        max_tokens=256,
        extra_body={"thinking": {"type": "disabled"}},
    )
    print(completion.choices[0].message.content)
    await client.close()

asyncio.run(main())
'@ | .\.venv\Scripts\python.exe -
```

При нагрузке бесплатный `glm-4.7-flash` может вернуть `429` с кодом `1305`
(«service may be temporarily overloaded»). `OPENAI_MAX_RETRIES` включает
повторы на стороне SDK; для ручной проверки просто повторите запрос позже.

## ИИ-соавтор mini-app

Включение:

```dotenv
ENABLE_AGENT_COLLABORATION=true
AGENT_PROVIDER=openai   # официальный OpenAI SDK
```

Доступные значения `AGENT_PROVIDER`:

| Значение | Транспорт | Когда использовать |
| --- | --- | --- |
| `openai` / `openai-sdk` | OpenAI SDK | Официальный OpenAI API и совместимые модели. |
| `api` | `httpx` | Любой OpenAI-совместимый HTTP API, включая YandexGPT/Ollama/OpenRouter. |
| `webhook` | `httpx` | Внешний агент, реализующий `POST /collaborate`. |
| `none` | — | Агент отключён, mini-app работают вручную. |

Пример вызова:

```http
POST /api/v1/agents/collaborate
Authorization: Bearer <JWT>
Content-Type: application/json

{
  "app_id": "research-board",
  "session_id": "…",
  "expected_version": 3,
  "user_instruction": "Добавь утверждение, что выборка мала, и отметь его как спорное",
  "auto_apply_safe": true
}
```

Ответ содержит:

- `applied_operations` — безопасные операции, уже применённые к состоянию;
- `pending_confirmations` — критические операции, ожидающие пользователя;
- `rejected_operations` — операции, отклонённые API приложения;
- `proposed_operations` — все предложения модели;
- `warnings` — проблемы разбора tool calls;
- `state_version` — актуальная версия после применения.

Инструменты строятся из `backend/registry/actions.py`: имена действий берутся
из Registry, а JSON Schema аргументов — из тех же Pydantic-моделей, что
валидируют API mini-app. `const` в JSON Schema заменяется на `enum`, чтобы
схема принималась разными OpenAI-совместимыми провайдерами. Имена инструментов
проверяются по манифесту, поэтому модель не может вызвать действие, которого
нет в приложении.

### Особенности Data Explorer

Data Explorer применяет безопасные изменения конфигурации через
`PUT /api/data-explorer/sessions/{session_id}`, а критические действия —
через `POST /actions`. Сервер сам переводит операции `set_filter`, `set_group_by`
и `set_what_if` в актуальную конфигурацию. Поддерживаются только операторы
фильтра `eq`, `contains`, `gte`, `lte`; остальные возвращаются в
`rejected_operations` с пояснением. Действия `add_chart` и `delete_rows` в API
Data Explorer не входят, поэтому они вообще не предлагаются модели как
инструменты.

Если провайдер вернул невалидный JSON аргументов инструмента, такая операция
не применяется, а причина попадает в `warnings`.

### «Новая сессия» в режиме «Изменить»

Режим «Изменить» отправляет запрос в `POST /api/v1/agents/collaborate`, поэтому
проверка намерения есть и там. Если инструкция явно просит начать заново
(«нужна новая сессия», «создай сессию», «с нуля»), сервер не вызывает агента и
не тратит лимит ИИ, а возвращает:

```json
{ "status": "new_session", "agent_id": "studio", "reply_text": "Открываю …" }
```

Оболочка показывает ответ как обычное сообщение и открывает экран запуска
приложения. Без этой проверки модель предлагала «удалить задачи и начать
заново», хотя новую сессию создаёт только оболочка. Намерение распознаётся
одной функцией `backend/core/intent.py` и для чата, и для агента.

## Единый ассистент

В интерфейсе нет отдельной кнопки «ИИ-соавтор»: один чат отвечает на вопросы,
видит все сессии mini-app этого диалога и умеет менять активную в режиме
«Изменить». Оба сценария идут из одного места и используют одну историю
диалога.

`POST /api/v1/chat/route` принимает:

```json
{
  "query": "Что сейчас в плане?",
  "conversation_id": "…",
  "attachments": [
    { "name": "sales.csv", "mime": "text/csv", "size": 2048, "text": "…" }
  ],
  "context": {
    "app_id": "project-planner",
    "session_id": "…",
    "state_version": 3,
    "view": "timeline"
  }
}
```

Правила:

- `context` содержит только идентификаторы. Состояние mini-app читает сервер:
  он загружает **все** сессии диалога (с проверкой владельца), а `context`
  лишь указывает, какая сессия открыта на канвасе. Поэтому подделанный запрос
  не получит чужую сессию, а ответ не зависит от того, на какой вкладке был
  пользователь. В промпт состояние попадает как данные, а не как инструкции.
- Основная сессия для полного состояния — сессия приложения, выбранного
  маршрутом; остальные сессии идут в промпт кратко (id, версия, статус,
  усечённый `payload`), с общим лимитом `CONVERSATION_CONTEXT_MAX_CHARS`.
- Ответ маршрута содержит `session_id`/`state_version`: чат открывает
  существующую сессию приложения, а не создаёт новую вкладку с нуля.
- Явная просьба начать заново («новая сессия», «создай сессию», «с нуля»)
  или выбор «Новая сессия» на канвасе — это действие, а не вопрос к модели.
  Маршрут возвращается со `session_id: null`, оболочка открывает экран запуска
  приложения, и старая сессия не переоткрывается. Модель при этом не вызывается.
  Выбор «Новая сессия» действует только для той вкладки, где он сделан: если
  маршрут ушёл в другое приложение, его существующая сессия открывается как
  обычно.
- Текст вложений извлекается в браузере, ограничивается по размеру на клиенте
  и на сервере и помечается как недоверенные данные. Бинарные форматы пока не
  поддерживаются: CSV, TSV, JSON, MD, TXT, LOG.
- Если есть вложения или открыта существующая сессия диалога, ассистент
  отвечает текстом даже при `status: "matched"`: маршрут остаётся в `inspect`,
  а канвас открывает нужную сессию.
- Критические изменения по-прежнему делает `POST /api/v1/agents/collaborate`
  с confirmation gate; чат только передаёт инструкцию.

## Безопасность и ограничения

- Ключи читаются только из переменных окружения и не сохраняются в БД.
- Пользовательские инструкции и состояние сессии отправляются провайдеру;
  не передавайте в них секреты и конфиденциальные документы.
- Ответ модели не исполняется как код. UI по-прежнему строится только из
  allowlist-примитивов и валидируется Pydantic/JSON Schema.
- Критические операции (удаление, массовое изменение, экспорт) не применяются
  автоматически: сервер возвращает `pending_confirmations`.
- При ошибке провайдера обычный чат возвращает `502`/`504`, а SSE-стрим —
  событие `error`; mini-app остаются доступны в ручном режиме.
- `OPENAI_BASE_URL` должен указывать на доверенный endpoint. Не подставляйте
  URL из пользовательского ввода.

## Проверка

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q tests/test_ai_integration.py
```

Тесты используют fake-клиент OpenAI SDK и `httpx.MockTransport`, поэтому не
обращаются к внешней сети и не требуют реального ключа.
