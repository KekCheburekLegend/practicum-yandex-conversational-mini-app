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

export type CanvasTone = 'default' | 'accent' | 'success' | 'warning' | 'danger';

/** Small, app-owned facts surfaced in the shell status bar and header. */
export type CanvasMetric = {
  label: string;
  value: string;
  tone?: CanvasTone;
};

/**
 * Presentation telemetry reported by a mini-app to the shell. This is not a
 * backend contract: it only drives the project header and status bar.
 */
export type MiniAppStatus = {
  metrics: CanvasMetric[];
  /** Number of schedule/report conflicts, when the app has a notion of them. */
  conflicts?: number;
  /** Rough completion score for the current synthesis, 0–100. */
  synthesis?: number;
};

/** Which of the two canvas views the project header is showing. */
export type MiniAppDisplayMode = 'primary' | 'alternate';

/** One-shot command sent from the shell toolbar to the active mini-app. */
export type MiniAppCommand =
  | { id: number; kind: 'export' }
  | { id: number; kind: 'save' };

/** Props implemented by every mini-app placeholder/host. */
export type MiniAppProps = {
  appId: AppId;
  /** Backend conversation id used to create app sessions and handoffs. */
  conversationId: string;
  session: MiniAppSession | null;
  onSessionChange: (session: MiniAppSession) => void;
  onHandoff: (result: unknown) => void;
  onInspect: (value: unknown) => void;
  /** Optional shell-to-app display state; apps ignore what they do not need. */
  displayMode?: MiniAppDisplayMode;
  /** Optional shell toolbar command (export/save). */
  command?: MiniAppCommand | null;
  /** Optional telemetry for the shell status bar. */
  onStatus?: (appId: AppId, status: MiniAppStatus | null) => void;
  /**
   * Optional: lets the shell (AI companion) ask the app to show its own
   * confirmation dialog when an agent left an operation pending there.
   */
  onReviewRequest?: (handler: (() => void) | null) => void;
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
  /** Labels of the two canvas views the project header switches between. */
  views: { primary: string; alternate: string };
  /** Stable tab order; lower values come first. */
  order: number;
  /** Optional first-run card shown in an empty conversation. */
  quickStart?: { title: string; prompt: string; blurb: string };
  component: MiniAppComponent;
}

/** Declarative part of an app: everything except its (lazy) React surface. */
export type MiniAppConfig = Omit<MiniAppDefinition, 'component'>;

export function describeError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Не удалось выполнить запрос';
}
