import type { MiniAppConfig } from '../types';

/** Project Planner app manifest for the shell. */
const config: MiniAppConfig = {
  appId: 'project-planner',
  name: 'Project Planner',
  description: 'Задачи, сроки и зависимости',
  launchEndpoint: '/api/project-planner/sessions',
  views: { primary: 'План', alternate: 'Граф' },
  order: 20,
  quickStart: {
    title: 'Спланировать проект',
    prompt: 'Помоги составить план проекта и проверить зависимости',
    blurb: 'Задачи, сроки, зависимости и дедлайны',
  },
};

export default config;
