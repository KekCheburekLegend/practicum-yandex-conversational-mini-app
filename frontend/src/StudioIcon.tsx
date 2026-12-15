export type IconName =
  | 'chat'
  | 'settings'
  | 'plus'
  | 'conversation'
  | 'send'
  | 'studio'
  | 'data-explorer'
  | 'project-planner'
  | 'research-board'
  | 'inspect'
  | 'export'
  | 'save'
  | 'panel'
  | 'graph'
  | 'timeline'
  | 'close'
  | 'history'
  | 'sidebar'
  | 'sidebar-collapse'
  | 'filter'
  | 'redo'
  | 'check'
  | 'alert'
  | 'sparkle'
  | 'clock'
  | 'more'
  | 'paperclip'
  | 'arrow-up-right'
  | 'fullscreen'
  | 'fullscreen-exit'
  | 'zoom-in'
  | 'zoom-out';

const paths: Record<IconName, string> = {
  'data-explorer': 'M4 20h16M7 16v-5M12 16V4M17 16V8',
  'project-planner': 'M4 5h16v15H4V5ZM8 3v4M16 3v4M4 10h16M8 14h2M14 14h2',
  'research-board': 'M5 4h14v16H5V4ZM9 8h6M9 12h6M9 16h3',
  chat: 'M4 4h16v12H9l-5 4V4Z',
  settings: 'M4 7h16M4 17h16M8 4v6M16 14v6',
  plus: 'M12 5v14M5 12h14',
  conversation: 'M5 4h14v16H5V4Zm4 5h6M9 13h6',
  send: 'm5 12 7-7 7 7M12 5v15',
  studio: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  inspect: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 5 5',
  export: 'M12 15V3m0 0L8 7m4-4 4 4M5 14v5h14v-5',
  save: 'M5 4h11l3 3v13H5V4Zm4 0v5h6V4M8 20v-7h8v7',
  panel: 'M4 4h16v16H4V4Zm5 0v16',
  graph: 'M4 20V4m0 16h16M8 15l4-5 4 3 3-7',
  timeline: 'M4 6h16M4 12h10M4 18h14M8 4v4M14 10v4M10 16v4',
  close: 'M6 6l12 12M18 6 6 18',
  history: 'M4 12a8 8 0 1 0 3-6M4 4v5h5',
  // Panel/sidebar toggle: a framed column. `sidebar-collapse` adds a chevron
  // pointing left so the button reads "hide list" rather than "reload".
  sidebar: 'M4 4h16v16H4V4Zm5 0v16M12 9l3 3-3 3',
  'sidebar-collapse': 'M4 4h16v16H4V4Zm5 0v16M15 9l-3 3 3 3',
  filter: 'M4 6h16M7 12h10M10 18h4',
  redo: 'M20 12a8 8 0 1 1-3-6.2M20 4v5h-5',
  check: 'M5 12.5l4.5 4.5L19 7',
  alert: 'M12 4 3 20h18L12 4Zm0 5v6M12 17.5v.5',
  sparkle: 'm12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 4v4.5l3 2',
  more: 'M12 5h.01M12 12h.01M12 19h.01',
  paperclip: 'm21 11.5-8.5 8.5a6 6 0 0 1-8.5-8.5l8-8a4 4 0 0 1 5.7 5.7l-8 8a2 2 0 0 1-2.9-2.9l7.6-7.6',
  'arrow-up-right': 'M7 17 17 7M9 7h8v8',
  fullscreen: 'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
  'fullscreen-exit': 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
  'zoom-in': 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 5 5M8 11h6M11 8v6',
  'zoom-out': 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 5 5M8 11h6',
};

export function appIconName(appId: string): IconName {
  return Object.hasOwn(paths, appId) ? (appId as IconName) : 'studio';
}

export function StudioIcon({ name }: { name: IconName }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
