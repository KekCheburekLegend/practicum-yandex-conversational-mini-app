/**
 * Catalogue of backend capabilities and their current UI status.
 *
 * This is a product/QA aid, not a backend contract: it documents what the API
 * already exposes versus what the Chat Shell wires up today, so gaps are
 * visible instead of hidden. Keep it in sync when an endpoint starts being
 * used or a new one is added.
 */

export type CapabilityStatus = 'available' | 'partial' | 'missing';

export type Capability = {
  /** Short human label, shown as the row title. */
  label: string;
  /** The HTTP surface that powers (or would power) the feature. */
  endpoint: string;
  status: CapabilityStatus;
  /** What works today / what the gap is. */
  note: string;
};

export type CapabilityGroup = {
  id: string;
  title: string;
  items: Capability[];
};

export const capabilityGroups: CapabilityGroup[] = [
  {
    id: 'shell',
    title: 'Диалоги и маршрутизация',
    items: [
      {
        label: 'Маршрутизация запроса в mini-app',
        endpoint: 'POST /api/v1/chat/route',
        status: 'available',
        note: 'Работает: авто-выбор приложения, ручной выбор из кандидатов, Inspect трассировки.',
      },
      {
        label: 'История диалогов',
        endpoint: 'GET /api/v1/conversations · /{id}/history',
        status: 'available',
        note: 'Список и синхронизация истории включены; в оффлайн-режиме — локальная копия.',
      },
      {
        label: 'Удаление диалога',
        endpoint: 'DELETE /api/v1/conversations/{id}',
        status: 'available',
        note: 'Кнопка удаления в списке диалогов с подтверждением; синхронизировано с сервером.',
      },
      {
        label: 'Аккаунт: вход / регистрация',
        endpoint: 'POST /api/v1/auth/login · /register',
        status: 'available',
        note: 'Форма входа и регистрации подключена, гость входит автоматически.',
      },
      {
        label: 'Выход из аккаунта',
        endpoint: 'POST /api/v1/auth/logout',
        status: 'available',
        note: 'Кнопка «Выйти» в футере списка диалогов очищает cookie и локальную сессию.',
      },
      {
        label: 'Inspect-трассировка маршрута',
        endpoint: 'GET /api/v1/inspect/{route_trace_id}',
        status: 'partial',
        note: 'Данные трассы приходят с ответом; отдельный дозапрос по id не используется.',
      },
    ],
  },
  {
    id: 'apps',
    title: 'Mini-app: общее',
    items: [
      {
        label: 'Каталог приложений',
        endpoint: 'GET /api/v1/apps · /{app_id}',
        status: 'partial',
        note: 'Реестр в UI статический; живой манифест бэкенда не запрашивается.',
      },
      {
        label: 'Экспорт итога в чат',
        endpoint: 'POST /api/v1/runtime/handoff',
        status: 'available',
        note: 'Кнопка «Вернуть итог в чат» переводит состояние сессии в сообщение.',
      },
      {
        label: 'История версий',
        endpoint: 'GET …/sessions/{id}?version={n}',
        status: 'available',
        note: 'Список версий сессии (state_version) виден в Inspector для всех mini-app.',
      },
      {
        label: 'Откат к версии',
        endpoint: 'POST …/sessions/{id}/rollback/{version}',
        status: 'available',
        note: 'Кнопка «Откатить» в Inspector применяет выбранную версию с проверкой конфликта.',
      },
      {
        label: 'Журнал критических операций',
        endpoint: 'GET …/sessions/{id}/audit',
        status: 'available',
        note: 'Секция «Журнал операций» в Inspector показывает удаления/экспорт и решения.',
      },
    ],
  },
  {
    id: 'data-explorer',
    title: 'Data Explorer',
    items: [
      {
        label: 'Загрузка данных и фикстуры',
        endpoint: 'POST /api/data-explorer/sessions',
        status: 'available',
        note: 'CSV/JSON и готовые фикстуры продаж.',
      },
      {
        label: 'Фильтры, группировка, What-If',
        endpoint: 'PUT /api/data-explorer/sessions/{id}',
        status: 'available',
        note: 'Конфигурация сохраняется с проверкой версии и обработкой конфликта.',
      },
      {
        label: 'Критические действия (сброс/экспорт)',
        endpoint: 'POST …/actions · /confirmations/{id}',
        status: 'partial',
        note: 'Эндпоинт подтверждений используется карточкой агента в чате; отдельного диалога для них в интерфейсе Explorer нет.',
      },
      {
        label: 'Журнал изменений Explorer',
        endpoint: 'GET …/sessions/{id}/audit',
        status: 'available',
        note: 'Audit-журнал Explorer виден в Inspector наравне с другими mini-app.',
      },
      {
        label: 'Правка ячеек в таблице',
        endpoint: '—',
        status: 'missing',
        note: 'Исходные данные неизменяемы по контракту; inline-правки не планируются.',
      },
      {
        label: 'Расширенный dashboard',
        endpoint: 'локальные агрегаты (view.aggregates / view.rows)',
        status: 'available',
        note: 'Chart-режим: суммы по группам, доли, гистограмма распределения, среднее по группам и сравнение what-if «до/после».',
      },
    ],
  },
  {
    id: 'project-planner',
    title: 'Project Planner',
    items: [
      {
        label: 'Запуск и операции плана',
        endpoint: 'POST /api/project-planner/sessions · /actions',
        status: 'available',
        note: 'Добавление задач, зависимости, дедлайн, массовый сдвиг, удаление.',
      },
      {
        label: 'Подтверждения',
        endpoint: 'POST …/confirmations/{id}',
        status: 'available',
        note: 'Удаление/сдвиг/экспорт проходят через диалог подтверждения.',
      },
      {
        label: 'Редактирование задач на холсте',
        endpoint: 'POST /api/project-planner/actions (update_task)',
        status: 'available',
        note: 'Перетаскивание полосы вправо сдвигает задачу (длительность поднимается, чтобы зависимые задачи сдвинулись), правый край меняет длительность; текущие дни видны при перетаскивании. Узлы графа двигаются по (x/y). Двойной клик/Enter открывает форму. Назад полосу не двигает расчёт CPM.',
      },
      {
        label: 'Откат и журнал',
        endpoint: 'GET …/audit · POST …/rollback/{version}',
        status: 'available',
        note: 'История версий, откат и журнал операций доступны в Inspector.',
      },
    ],
  },
  {
    id: 'research-board',
    title: 'Research Board',
    items: [
      {
        label: 'Запуск и операции доски',
        endpoint: 'POST /api/research-board/sessions · /actions',
        status: 'available',
        note: 'Утверждения, источники, доказательства, связи, разрешение противоречий.',
      },
      {
        label: 'Критические действия и фильтры',
        endpoint: 'POST …/confirmations/{id}',
        status: 'available',
        note: 'Массовое удаление и экспорт — через диалог; фильтры по статусу утверждений.',
      },
      {
        label: 'Откат и журнал',
        endpoint: 'GET …/audit · POST …/rollback/{version}',
        status: 'available',
        note: 'История версий, откат и журнал операций доступны в Inspector.',
      },
    ],
  },
  {
    id: 'agents',
    title: 'ИИ-агенты',
    items: [
      {
        label: 'Статус ИИ-слоя',
        endpoint: 'GET /api/v1/agents/status',
        status: 'available',
        note: 'Секция «ИИ-агенты» в Inspector показывает включённость и зарегистрированные агенты.',
      },
      {
        label: 'Совместная работа агентов',
        endpoint: 'POST /api/v1/agents/collaborate',
        status: 'missing',
        note: 'Эндпоинт регистрации и совместной работы агентов не задействован в интерфейсе.',
      },
    ],
  },
];
