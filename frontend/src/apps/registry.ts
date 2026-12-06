import type { AppId } from '../api/types';
import { DataExplorerApp } from './data-explorer/DataExplorerApp';
import { ProjectPlannerApp } from './project-planner/ProjectPlannerApp';
import { ResearchBoardApp } from './research-board/ResearchBoardApp';
import type { MiniAppDefinition } from './types';

/** Built-in fallback registry; mirrors GET /api/v1/apps for the dev shell. */
export const miniAppRegistry = [
  {
    appId: 'data-explorer',
    name: 'Data Explorer',
    description: 'Данные, фильтры и сценарии what-if',
    launchEndpoint: '/api/data-explorer/sessions',
    component: DataExplorerApp,
  },
  {
    appId: 'project-planner',
    name: 'Project Planner',
    description: 'Задачи, сроки и зависимости',
    launchEndpoint: '/api/project-planner/sessions',
    component: ProjectPlannerApp,
  },
  {
    appId: 'research-board',
    name: 'Research Board',
    description: 'Утверждения, источники и доказательства',
    launchEndpoint: '/api/research-board/sessions',
    component: ResearchBoardApp,
  },
] as const satisfies readonly MiniAppDefinition[];

export const miniAppIds: readonly AppId[] = miniAppRegistry.map((app) => app.appId);

export const miniAppsById = miniAppRegistry.reduce<Record<AppId, MiniAppDefinition>>(
  (result, app) => {
    result[app.appId] = app;
    return result;
  },
  {} as Record<AppId, MiniAppDefinition>,
);

export function isAppId(value: unknown): value is AppId {
  return typeof value === 'string' && (miniAppIds as readonly string[]).includes(value);
}

export function getMiniApp(appId: string | null | undefined): MiniAppDefinition | undefined {
  return isAppId(appId) ? miniAppsById[appId] : undefined;
}
