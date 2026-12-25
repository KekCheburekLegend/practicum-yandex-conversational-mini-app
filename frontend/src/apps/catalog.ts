import type { AppId } from '../api/types';
import type { MiniAppConfig } from './types';

/**
 * Declarative mini-app catalogue.
 *
 * Every folder under `src/apps` that ships an `app.config.ts` is discovered
 * here; there is no central list of apps to update. The same config drives the
 * shell tabs, the app header labels and the session API paths.
 */

type ConfigModule = { default: MiniAppConfig };

const configModules = import.meta.glob<ConfigModule>('./*/app.config.ts', {
  eager: true,
});

export const miniAppConfigs: readonly MiniAppConfig[] = Object.entries(configModules)
  .map(([path, module]) => {
    const folder = path.split('/')[1];
    const config = module.default;
    if (config.appId !== folder) {
      throw new Error(
        `app.config.ts in '${folder}' declares appId '${config.appId}'; the folder name is authoritative.`,
      );
    }
    return config;
  })
  .sort((left, right) => left.order - right.order || left.appId.localeCompare(right.appId));

export const miniAppIds: readonly AppId[] = miniAppConfigs.map((config) => config.appId);

export const miniAppsById: Readonly<Record<AppId, MiniAppConfig>> = Object.fromEntries(
  miniAppConfigs.map((config) => [config.appId, config]),
);

/** First app in tab order; the shell opens it when nothing else is selected. */
export const DEFAULT_APP_ID: AppId = miniAppConfigs[0]?.appId ?? '';

export function isAppId(value: unknown): value is AppId {
  return typeof value === 'string' && Object.hasOwn(miniAppsById, value);
}

export function getMiniAppConfig(appId: string | null | undefined): MiniAppConfig | undefined {
  return isAppId(appId) ? miniAppsById[appId] : undefined;
}

/** Session CRUD lives under the launch endpoint of every app (`…/sessions`). */
export function sessionPath(appId: AppId, sessionId: string): string {
  const config = getMiniAppConfig(appId);
  if (!config) throw new Error(`Unknown mini-app: ${appId}`);
  return `${config.launchEndpoint}/${encodeURIComponent(sessionId)}`;
}
