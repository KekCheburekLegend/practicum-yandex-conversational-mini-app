import type { MiniAppConfig } from '../types';

/** Research Board app manifest for the shell. */
const config: MiniAppConfig = {
  appId: 'research-board',
  name: 'Research Board',
  description: 'Утверждения, источники и доказательства',
  launchEndpoint: '/api/research-board/sessions',
  views: { primary: 'Доска', alternate: 'Граф' },
  order: 30,
  quickStart: {
    title: 'Проверить исследование',
    prompt: 'Помоги проверить утверждения и собрать источники',
    blurb: 'Утверждения, источники и противоречия',
  },
};

export default config;
