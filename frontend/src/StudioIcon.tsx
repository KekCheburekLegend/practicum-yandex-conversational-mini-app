type IconName = 'chat' | 'settings' | 'plus' | 'conversation' | 'send' | 'studio' | 'data-explorer' | 'project-planner' | 'research-board';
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
};
export function StudioIcon({ name }: { name: IconName }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
