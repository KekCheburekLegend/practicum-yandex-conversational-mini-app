import { describe, expect, it } from 'vitest';
import { miniAppConfigs } from './catalog';
import { getMiniApp, isAppId, miniAppIds, miniAppRegistry, miniAppsById } from './registry';

describe('mini-app registry', () => {
  it('discovers every app folder that ships an app.config.ts', () => {
    expect(miniAppIds).toEqual(['data-explorer', 'project-planner', 'research-board']);
    expect(miniAppConfigs.map((config) => config.appId)).toEqual([...miniAppIds]);

    for (const app of miniAppRegistry) {
      expect(getMiniApp(app.appId)).toBe(app);
      expect(miniAppsById[app.appId]).toMatchObject({
        appId: app.appId,
        name: app.name,
        launchEndpoint: app.launchEndpoint,
      });
      expect(app.launchEndpoint).toContain('/sessions');
      // Components are React.lazy wrappers: the shell downloads each app
      // separately, so the entry is resolved on first render.
      expect(app.component).toMatchObject({ $$typeof: Symbol.for('react.lazy') });
    }
  });

  it('rejects unknown app ids', () => {
    expect(isAppId('data-explorer')).toBe(true);
    expect(isAppId('unknown')).toBe(false);
    expect(isAppId(null)).toBe(false);
    expect(getMiniApp('unknown')).toBeUndefined();
  });

  it('keeps every first-run card pointing at a registered app', () => {
    const cards = miniAppConfigs.flatMap((config) => config.quickStart ? [config.appId] : []);
    expect(cards).toEqual(['data-explorer', 'project-planner', 'research-board']);
    for (const appId of cards) expect(isAppId(appId)).toBe(true);
  });
});
