# Frontend API client

Typed `fetch` wrapper for the Chat Shell and mini-apps. It does not depend on
React or on the renderer; UI code can import it from `src/api`.

## Configuration

The base URL defaults to the current origin (Vite proxies /api to the backend) and can be overridden at
Vite start/build time, for example with `frontend/.env.local`:

```dotenv
VITE_API_BASE_URL=http://localhost:8000
```

PowerShell one-liner: `$env:VITE_API_BASE_URL='http://localhost:8000'; npm run dev`.
Restart the Vite dev server after changing the variable.

Every request uses `credentials: 'include'`, so the backend auth cookie is sent
with the request. Plain objects/arrays are serialized as JSON automatically;
`FormData` is sent untouched so the browser can set the multipart boundary.

## Usage

```ts
import {
  ApiError,
  guestLogin,
  routeMessage,
  createDataExplorerSessionFromFile,
  getDataExplorerSession,
  saveDataExplorerConfig,
  runtimeHandoff,
} from './api';

await guestLogin(); // POST /api/v1/auth/guest, returns User

const route = await routeMessage({
  query: 'Изучи продажи',
  conversation_id: 'optional-existing-conversation',
});
const trace = await getInspect(route.route_trace_id);

const session = await createDataExplorerSessionFromFile(file, route.conversation_id);
const updated = await saveDataExplorerConfig(
  session.state.session_id,
  session.state.state_version,
  { filters: [], group_by: null, what_if: null },
);
const handoff = await runtimeHandoff({
  app_id: 'data-explorer',
  session_id: updated.state.session_id,
  version: updated.state.state_version,
});

try {
  // ...
} catch (error) {
  if (error instanceof ApiError && error.status === 409) {
    // error.detail contains the backend message; error.body the raw payload
  }
}
```

Other available groups:

- Auth: `guestLogin`, `me`.
- Chat: `routeMessage`, `getInspect`, `listConversations`, `getConversationHistory`.
- Runtime: `runtimeHandoff` (`POST /api/v1/runtime/handoff`).
- Data Explorer: `createDataExplorerSessionFromFile`,
  `createDataExplorerSessionFromFixture`, `getDataExplorerSession`,
  `saveDataExplorerConfig`, `handoffDataExplorer`.
- Project Planner: `createProjectPlannerSession`,
  `getProjectPlannerSession`, `projectPlannerAction`, `confirmProjectPlanner`,
  `handoffProjectPlanner`, `getProjectPlannerAudit`.
- Research Board: `createResearchBoardSession`, `getResearchBoardSession`,
  `researchBoardAction`, `confirmResearchBoard`, `handoffResearchBoard`,
  `getResearchBoardAudit`.
- Registry: `listApps`.

## Backend contract notes

- Mini-app routes intentionally use their real prefixes
  (`/api/data-explorer/...`, `/api/project-planner/...`,
  `/api/research-board/...`); auth and chat use `/api/v1/...`.
- `guestLogin` unwraps the current `{ status, user }` response, but also
  accepts a bare `User` if the backend is simplified later.
- `listConversations` unwraps the runtime's `{ conversations: [...] }`
  envelope (a bare array is also accepted). Each summary may carry
  `active_session_id` and `sessions` for restoring mini-app panels.
- `getConversationHistory` calls
  `GET /api/v1/conversations/{id}/history`, returns the runtime envelope
  `{ conversation, messages, sessions }`, and normalizes `message_id` into
  `id` plus `conversation_id` so callers get the `ConversationHistory` shape.
  A 404 is surfaced as a normal `ApiError` for fallback handling.
- `runtimeHandoff` is the shared endpoint used by all three mini-apps; it
  persists a studio message and returns `{ message_id, result, ... }`.
- `listApps` targets `GET /api/v1/apps`. It surfaces `ApiError` 404 instead of
  silently returning `[]`; callers may use a local fallback list. Both
  `AppInfo[]` and `{ apps: AppInfo[] }` shapes are accepted; the backend's
  manifest `title` is normalized into `name`.
- Planner confirmation currently accepts only `{ decision }`; the optional
  `expectedVersion` argument is sent only when supplied. Research Board
  confirmation requires `expected_version` and enforces it server-side.
- Session/state types are deliberately permissive (`[key: string]: unknown`)
  while mini-app payloads evolve; `ui_schema` is returned as raw JSON and must
  still be validated by the renderer.

## Tests

```sh
npm test
```

`src/api/client.test.ts` mocks `fetch` and covers auth, JSON and multipart
requests, query parameters, action/confirm/handoff/audit URLs and `ApiError`
mapping.
