# Расширение платформы: как добавить mini-app

Платформа не содержит центрального списка приложений. Backend и frontend
обнаруживают mini-app по файлам в их собственных папках, поэтому новое
приложение не требует правок в `main.py`, `registry.ts`, `App.tsx`, типах
`AppId` или runtime.

## 1. Backend-пакет

Создайте пакет `backend/<app_id>/` (имя папки может отличаться от `app_id`,
но тогда обновите импорты внутри пакета). Минимальный набор:

```
backend/<app_id>/
  __init__.py
  manifest.py   # manifest() -> AppManifest
  storage.py    # класс стора приложения (BaseAppStore)
  handoff.py    # build_result(session, state, conversation_id, dataset) -> dict
  app.py        # FastAPI router, обычно с префиксом /api/<app_id>
  plugin.py     # PLUGIN = AppPlugin(...)
```

`plugin.py` — единственная точка интеграции:

```python
from registry.plugins import AppPlugin

PLUGIN = AppPlugin(
    manifest=manifest,
    store=MyStore,
    router=router,
    launch_endpoint="/api/<app_id>/sessions",
    handoff=build_result,
    not_found_errors=(NotFound,),
    conflict_errors=(Conflict,),
    invalid_action_errors=(InvalidAction,),
)
```

`registry/plugins.py` сканирует каталог `backend/` при старте, импортирует
каждый `*/plugin.py`, валидирует manifest и требует, чтобы у активного
приложения были store, router, launch endpoint и handoff. Дубликаты `app_id` и
невалидные manifest'ы роняют старт приложения — приложение не «появляется
наполовину».

Из этого единственного описания платформа выводит:

- `GET /api/v1/apps` и полноценный manifest приложения;
- `POST /api/v1/chat/route` (title и `launch_endpoint` в ответе);
- загрузку состояния открытой сессии в ответ ассистента;
- `POST /api/v1/runtime/handoff` и текст итогового сообщения;
- подключение HTTP-router'а и mapping исключений в `404/409/422`.

### Manifest

`manifest()` должен возвращать валидный `AppManifest`:

- `app_id` — `^[a-z0-9-]+$`, совпадает с id во frontend;
- `intents` — непустой уникальный список;
- `input_schema` / `output_schema` — JSON Schema;
- `allowed_actions`, `critical_actions` (`critical` ⊆ `allowed`);
- `state_schema_version`.

### Маршрутизация

Детерминированный router читает корпус `manifests/*.json`: добавьте туда
описания запросов/intents для нового приложения, иначе правило не сможет его
выбрать. Это данные, а не код.

### Handoff

`build_result` получает `AppSession`, выбранный `StateVersion`, id диалога и
(для Data Explorer) `Dataset`. Верните структурированный словарь: runtime
добавит конверт версии и сохранит его как `studio`-сообщение с audit trail.

## 2. Frontend-папка

```
frontend/src/apps/<app_id>/
  app.config.ts   # MiniAppConfig, default export
  entry.tsx       # export { MyApp as default } from './MyApp'
  MyApp.tsx       # React-компонент, MiniAppProps
```

`app.config.ts` должен объявить `appId`, совпадающий с именем папки:

```ts
const config: MiniAppConfig = {
  appId: 'my-app',
  name: 'My App',
  description: 'Короткое описание для вкладки',
  launchEndpoint: '/api/my-app/sessions',
  views: { primary: 'Таблица', alternate: 'График' },
  order: 40,
  quickStart: {
    title: 'Открыть My App',
    prompt: 'Помоги разобрать мою задачу',
    blurb: 'Что увидит пользователь',
  },
};
export default config;
```

`apps/catalog.ts` собирает конфиги через `import.meta.glob`, `apps/registry.ts`
лениво подключает `entry.tsx` (`React.lazy`). Из конфига автоматически
появляются вкладка, стартовая карточка, подписи видов канваса и путь
`GET/POST/DELETE` сессии. `AppId` — строка, членство проверяется в рантайме
через реестр.

Компонент получает общий `MiniAppProps` (сессия, `onSessionChange`,
`onHandoff`, `onInspect`, команды тулбара) и рисует интерфейс либо через
`SchemaRenderer`, либо собственными средствами. UI-схемы проходят allowlist из
`renderer/ui-contract.json`; этот же файл читает `scripts/evaluate.py`, поэтому
renderer и evaluator не расходятся.

## 3. Проверка

```powershell
# backend: discovery, manifest и routing
python -m pytest -q tests/test_plugins.py tests/test_registry.py tests/test_router.py

# frontend: конфиг, реестр, ленивая загрузка
cd frontend
npm test
npm run build
```

`tests/test_plugins.py` проверяет, что все launch endpoints и router'ы
смонтированы, а `npm run build` — что `app.config.ts` и `entry.tsx` есть у
каждого приложения (иначе сборка падает на этапе discovery).
