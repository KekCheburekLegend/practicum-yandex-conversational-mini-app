// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { readAppearance, DEFAULT_APPEARANCE } from './useAppearance';
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
it('restores saved system mode and accent', () => {
  localStorage.setItem('studio.appearance.v1', JSON.stringify({ theme: 'system', accent: '#10b981' }));
  expect(readAppearance()).toEqual({ theme: 'system', accent: '#10b981' });
});
it('restores the cute cats theme while keeping legacy saved values valid', () => {
  localStorage.setItem('studio.appearance.v1', JSON.stringify({ theme: 'cats', accent: '#e8799a' }));
  expect(readAppearance()).toEqual({ theme: 'cats', accent: '#e8799a' });
  localStorage.setItem('studio.appearance.v1', JSON.stringify({ theme: 'light', accent: '#4b596e' }));
  expect(readAppearance()).toEqual({ theme: 'light', accent: '#4b596e' });
});
it('recovers from invalid storage and unsafe color values', () => {
  localStorage.setItem('studio.appearance.v1', '{'); expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
  localStorage.setItem('studio.appearance.v1', JSON.stringify({ theme: 'evil', accent: 'url(x)' }));
  expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
});
it('works when storage is disabled', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
});
