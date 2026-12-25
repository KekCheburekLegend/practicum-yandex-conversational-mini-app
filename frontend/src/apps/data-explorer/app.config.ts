import type { MiniAppConfig } from '../types';

/**
 * Data Explorer app manifest for the shell.
 *
 * Adding a mini-app means dropping a folder with `app.config.ts`, `entry.tsx`
 * and its component; `apps/catalog.ts` discovers the config and the registry
 * lazy-loads the entry, so no shared file has to be edited.
 */
const config: MiniAppConfig = {
  appId: 'data-explorer',
  name: 'Data Explorer',
  description: 'Данные, фильтры и сценарии what-if',
  launchEndpoint: '/api/data-explorer/sessions',
  views: { primary: 'Таблица', alternate: 'График' },
  order: 10,
  quickStart: {
    title: 'Разобрать данные',
    prompt: 'Покажи продажи и помоги сравнить сценарии',
    blurb: 'Загрузите таблицу, настройте фильтры и сравните сценарии',
  },
};

export default config;
