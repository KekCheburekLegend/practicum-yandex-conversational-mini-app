# Research Board API

Research Board — встроенный mini-app общего FastAPI-приложения (`backend/main.py`). Он использует общий Runtime: PostgreSQL, версии состояния `state_versions`, сессии `app_sessions` и журнал `audit_events`.

## Запуск и авторизация

Из корня репозитория настройте переменные `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_PORT` (и при необходимости `POSTGRES_HOST`), примените миграции и запустите приложение:

```powershell
python -m alembic -c backend/alembic.ini upgrade head
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

OpenAPI доступна по адресу `http://127.0.0.1:8000/docs`. Все ручки Research Board требуют аутентификации: `POST /api/v1/auth/guest` создаёт гостя, `POST /api/v1/auth/register` и `POST /api/v1/auth/login` — пользователя с паролем. JWT хранится в HttpOnly cookie; для Swagger можно передать его в заголовке `Authorization: Bearer <token>`. Доступ к сессии разрешён только владельцу диалога (или администратору).

## Формат доски

- `claims` хранят текст утверждения, `sources` — заголовок и HTTP(S)-адрес, `evidence` — фрагмент, идентификатор источника и необязательный `locator`.
- Направленная связь `links` связывает `from_id` с `to_claim_id`. Для фрагмента доказательства допустимы `supports` и `contradicts`; связь между утверждениями передаётся с `from_type: "claim"` и означает противоречие.
- Связь `contradicts` открыта до решения пользователя. `set_resolution` сохраняет `status: "resolved"` с объяснением в `note`; `status: "open"` повторно открывает противоречие.
- Идентификаторы уникальны внутри коллекции, а все ссылки должны указывать на элементы той же доски.
- В итоге для чата `confirmed_claims` — утверждения с поддерживающей связью и без открытых противоречий. `unsourced_claims` — утверждения без привязанного фрагмента, `unsupported_claims` — без поддерживающего фрагмента.

## Сессии и действия

Префикс всех ручек — `/api/research-board/sessions`.

| Запрос | Назначение |
| --- | --- |
| `POST` | Создать сессию из фикстуры или структурированной доски. |
| `GET /{id}` | Прочитать состояние и UI-схему. `version` выбирает сохранённую версию, `board_filter` управляет отображением утверждений. |
| `POST /{id}/actions` | Применить действие или запросить подтверждение критического действия. |
| `POST /{id}/confirmations/{confirmation_id}` | Принять решение по критическому действию. |
| `GET /{id}/handoff` | Получить state envelope, идентификаторы сессии и диалога и структурированный итог для чата. |
| `GET /{id}/audit` | Прочитать журнал критических операций. |
| `POST /{id}/rollback/{version}` | Восстановить выбранную версию как новую текущую. |

Запуск из чата:

```json
{
  "conversation_id": "conversation-1",
  "input": {"kind": "fixture", "fixture": "urban-trees"}
}
```

Для пользовательского ввода передайте `"input":{"kind":"structured","board":{...}}`. Формат доски описан в OpenAPI, а [urban-trees.json](../fixtures/research-board/urban-trees.json) содержит учебный пример. Данные фикстуры вымышленные; сервер не обращается к внешним источникам.

Действия правки требуют ожидаемую версию состояния:

```json
{
  "expected_version": 1,
  "operation": {
    "action": "update_claim",
    "claim": {"id": "night-heat", "text": "Ночный эффект охлаждения нужно проверить."}
  }
}
```

`add_claim` / `update_claim` принимают `claim`, `add_source` / `update_source` — `source`, `add_evidence` / `update_evidence` — `evidence`, `add_link` — `link`, `remove_link` — `link_id`, `set_resolution` — `link_id` и `resolution`. При несовпадении `expected_version` сервер возвращает `409` без записи новой версии.

`delete_claim` с `claim_id`, `bulk_delete_links` с `link_ids` и `export` возвращают `202` и объект `confirmation`. Подтверждение привязано к операции и версии, на которой она запрошена; после другой правки оно устаревает и требует новой заявки. Удаление утверждения каскадно удаляет его связи и решения.

Тело подтверждения:

```json
{"decision": "approve"}
```

`expected_version` в теле необязателен. Если он передан и не совпадает с текущей версией, сервер возвращает `409`. Если поле опущено, используется текущая версия на момент подтверждения. Подтверждённый экспорт возвращает `confirmation.export` — снимок состояния с версией, на которой экспорт был подтверждён; новая версия при экспорте не создаётся. Журнал аудита сохраняет запрос, отклонение, устаревание и исполнение операции.

## UI-контракт

Схема UI версии `1.0` использует `component_type`, `props` и `nodes`. Допустимые компоненты Research Board: `card`, `text`, `source-link`, `form`, `filter`. Фильтр `filter_claims` передаёт выбранное значение из `props.options` в `board_filter`; формы `add_*` описывают намерение действия, а `handoff` и `export` используют соответствующие ручки API.
