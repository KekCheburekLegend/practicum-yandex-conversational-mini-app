import { describe, expect, it } from 'vitest';
import { getMiniApp, isAppId, miniAppIds, miniAppRegistry, miniAppsById } from './registry';

describe('mini-app registry', () => {
  it('registers all three apps with host components', () => {
    expect(miniAppIds).toEqual(['data-explorer', 'project-planner', 'research-board']);

    for (const app of miniAppRegistry) {
      expect(typeof app.component).toBe('function');
      expect(getMiniApp(app.appId)).toBe(app);
      expect(miniAppsById[app.appId]).toBe(app);
      expect(app.launchEndpoint).toContain('/sessions');
    }
  });

  it('rejects unknown app ids', () => {
    expect(isAppId('data-explorer')).toBe(true);
    expect(isAppId('unknown')).toBe(false);
    expect(isAppId(null)).toBe(false);
    expect(getMiniApp('unknown')).toBeUndefined();
  });
});
