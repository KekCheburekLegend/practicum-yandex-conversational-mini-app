import type { ComponentType } from 'react';
import type {
  AppId,
  DataExplorerFixture,
  JsonObject,
  ProjectPlannerFixture,
  StateEnvelope,
  UiSchema,
} from '../api/types';
import type { Inspection } from '../renderer/schema';
import type { UIAction } from '../renderer/SchemaRenderer';

/**
 * Normalized mini-app session used by the Chat Shell host.
 *
 * App API responses wrap the versioned state plus a raw `ui_schema`; this type
 * flattens that view so every app component receives the same shape.
 */
export interface MiniAppSession {
  session_id: string;
  app_id: AppId;
  conversation_id: string | null;
  app_version: string;
  state_schema_version: string;
  state_version: number;
  updated_at: string;
  payload: JsonObject;
  ui_schema: UiSchema;
  /** Data Explorer rows/columns; other apps may add their own preview. */
  data?: unknown;
  confirmation?: unknown;
  [key: string]: unknown;
}

/** Props implemented by every mini-app placeholder/host. */
export type MiniAppProps = {
  appId: AppId;
  /** Backend conversation id used to create app sessions and handoffs. */
  conversationId: string;
  session: MiniAppSession | null;
  onSessionChange: (session: MiniAppSession) => void;
  onHandoff: (result: unknown) => void;
  onInspect: (value: unknown) => void;
};

export type MiniAppComponent = ComponentType<MiniAppProps>;

/** Common shape of GET/POST session views across the three app APIs. */
export interface MiniAppView<TState extends StateEnvelope = StateEnvelope> {
  state: TState;
  ui_schema: UiSchema;
  data?: unknown;
  confirmation?: unknown;
}

/** Converts one app-specific session view into the shared host session. */
export function toMiniAppSession<TState extends StateEnvelope>(
  appId: AppId,
  view: MiniAppView<TState>,
  conversationId?: string | null,
): MiniAppSession {
  return {
    ...view.state,
    app_id: appId,
    conversation_id: view.state.conversation_id ?? conversationId ?? null,
    payload: view.state.payload ?? {},
    ui_schema: view.ui_schema,
    data: view.data,
    confirmation: view.confirmation ?? undefined,
  };
}

/** Values emitted by app placeholders into the Shell Inspect panel. */
export type MiniAppInspectEvent =
  | { kind: 'schema'; appId: AppId; inspection: Inspection }
  | { kind: 'action'; appId: AppId; action: UIAction };

/** Launch sources supported by the current scaffolding. */
export type MiniAppLaunch =
  | {
      appId: 'data-explorer';
      conversationId: string;
      input:
        | { kind: 'file'; file: File }
        | { kind: 'fixture'; fixture: DataExplorerFixture };
    }
  | {
      appId: 'project-planner';
      conversationId: string;
      input: { kind: 'fixture'; fixture: ProjectPlannerFixture };
    }
  | {
      appId: 'research-board';
      conversationId: string;
      input: { kind: 'fixture'; fixture: 'urban-trees' };
    };

/** Metadata entry consumed by the Shell's tabs/panel. */
export interface MiniAppDefinition {
  appId: AppId;
  name: string;
  description: string;
  launchEndpoint: string;
  component: MiniAppComponent;
}

export function describeError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Не удалось выполнить запрос';
}
