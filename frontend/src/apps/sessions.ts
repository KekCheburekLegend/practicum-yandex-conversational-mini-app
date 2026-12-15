import { request } from '../api';
import type { AppId } from '../api/types';
import { sessionPath } from './catalog';
import { toMiniAppSession, type MiniAppSession, type MiniAppView } from './types';

/**
 * Loads one versioned session through its app endpoint.
 *
 * The path comes from the app's own config (`launchEndpoint`), so a new plugin
 * needs no change here.
 */
export async function fetchMiniAppSession(
  appId: AppId,
  sessionId: string,
  conversationId: string,
): Promise<MiniAppSession> {
  const view = await request<MiniAppView>(sessionPath(appId, sessionId));
  return toMiniAppSession(appId, view, conversationId);
}
