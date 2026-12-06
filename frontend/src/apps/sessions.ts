import {
  getDataExplorerSession,
  getProjectPlannerSession,
  getResearchBoardSession,
} from '../api';
import type { AppId } from '../api/types';
import { toMiniAppSession, type MiniAppSession } from './types';

/** Loads one versioned session through the app-specific endpoint. */
export async function fetchMiniAppSession(
  appId: AppId,
  sessionId: string,
  conversationId: string,
): Promise<MiniAppSession> {
  switch (appId) {
    case 'data-explorer': {
      const view = await getDataExplorerSession(sessionId);
      return toMiniAppSession(appId, view, conversationId);
    }
    case 'project-planner': {
      const view = await getProjectPlannerSession(sessionId);
      return toMiniAppSession(appId, view, conversationId);
    }
    case 'research-board': {
      const view = await getResearchBoardSession(sessionId);
      return toMiniAppSession(appId, view, conversationId);
    }
  }
}
