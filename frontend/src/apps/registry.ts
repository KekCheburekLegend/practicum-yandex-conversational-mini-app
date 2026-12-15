import { lazy } from 'react';
import type { MiniAppComponent, MiniAppDefinition } from './types';
import { isAppId, miniAppConfigs } from './catalog';

export { DEFAULT_APP_ID, getMiniAppConfig, isAppId, miniAppIds, miniAppsById } from './catalog';

type ComponentModule = { default: MiniAppComponent };

// Vite discovers the lazy entry points, so the shell downloads an app's code
// only when that app is opened. Missing `entry.tsx` fails at startup.
const componentModules = import.meta.glob<ComponentModule>('./*/entry.tsx');

function lazyComponent(appId: string): MiniAppComponent {
  const loader = componentModules[`./${appId}/entry.tsx`];
  if (!loader) {
    throw new Error(`mini-app '${appId}' has app.config.ts but no entry.tsx`);
  }
  return lazy(loader) as MiniAppComponent;
}

/** Built-in registry; mirrors GET /api/v1/apps for the dev shell. */
export const miniAppRegistry: readonly MiniAppDefinition[] = miniAppConfigs.map((config) => ({
  ...config,
  component: lazyComponent(config.appId),
}));

export function getMiniApp(appId: string | null | undefined): MiniAppDefinition | undefined {
  return isAppId(appId) ? miniAppRegistry.find((app) => app.appId === appId) : undefined;
}
