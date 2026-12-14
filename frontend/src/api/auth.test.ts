import { afterEach, expect, it, vi } from 'vitest';
import { login, register, me, ApiError } from './client';
afterEach(() => vi.unstubAllGlobals());
const user = { id: '1', username: 'egor', display_name: 'Егор', role: 'student' };
it('logs in using cookie credentials and returns the user', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ user })));
  vi.stubGlobal('fetch', fetcher);
  expect(await login('egor', 'password')).toEqual(user);
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/auth/login');
  expect(fetcher.mock.calls[0][1].credentials).toBe('include');
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ username: 'egor', password: 'password' });
});
it('registers using the backend contract', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ user })));
  vi.stubGlobal('fetch', fetcher);
  await register('egor', 'Егор', 'password');
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/auth/register');
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ username: 'egor', display_name: 'Егор', password: 'password' });
});
it('surfaces expired sessions as 401 without creating a guest', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Войдите' }), { status: 401 }));
  vi.stubGlobal('fetch', fetcher);
  await expect(me()).rejects.toBeInstanceOf(ApiError);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/auth/me');
});
