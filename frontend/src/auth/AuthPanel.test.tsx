// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthPanel } from './AuthPanel';
import { login, register } from '../api';
vi.mock('../api', () => ({ login: vi.fn(), register: vi.fn() }));
afterEach(() => vi.resetAllMocks());
it('shows login errors and allows switching to registration', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const done = vi.fn();
  try {
    act(() => root.render(<AuthPanel onAuthenticated={done} />));
    (container.querySelector('[name=username]') as HTMLInputElement).value = 'egor';
    (container.querySelector('[name=password]') as HTMLInputElement).value = 'secret';
    vi.mocked(login).mockRejectedValueOnce(new Error('Неверный логин или пароль'));
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Неверный логин');
    expect(done).not.toHaveBeenCalled();
    act(() => container.querySelectorAll('button')[1].click());
    (container.querySelector('[name=display_name]') as HTMLInputElement).value = 'Егор';
    vi.mocked(register).mockResolvedValueOnce({ id: '1', username: 'egor', display_name: 'Егор', role: 'student' });
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(register).toHaveBeenCalledWith('egor', 'Егор', 'secret');
    expect(done).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); container.remove(); }
});
