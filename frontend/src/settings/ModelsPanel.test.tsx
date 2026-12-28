// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createLlmConnection,
  deleteLlmConnection,
  getLlmConnections,
  setActiveLlmConnection,
  testLlmConnection,
  updateLlmConnection,
} from '../api';
import type { LlmConnection, LlmConnectionsResponse } from '../api/types';
import { ModelsPanel } from './ModelsPanel';

vi.mock('../api', () => ({
  getLlmConnections: vi.fn(),
  createLlmConnection: vi.fn(),
  updateLlmConnection: vi.fn(),
  deleteLlmConnection: vi.fn(),
  setActiveLlmConnection: vi.fn(),
  testLlmConnection: vi.fn(),
}));

function makeConnection(overrides: Partial<LlmConnection> = {}): LlmConnection {
  return {
    id: 'conn-1',
    name: 'Мой OpenRouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'gpt-test',
    api_key_masked: 'sk-…1234',
    has_api_key: true,
    temperature: null,
    max_tokens: null,
    extra_body: null,
    is_active: false,
    ...overrides,
  };
}

function response(overrides: Partial<LlmConnectionsResponse> = {}): LlmConnectionsResponse {
  return {
    connections: [makeConnection()],
    active_connection_id: null,
    studio: { enabled: true, model: 'studio-model', base_url: 'https://api.openai.com/v1' },
    ...overrides,
  };
}

function setValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(
    new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('ModelsPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.mocked(getLlmConnections).mockResolvedValue(response());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.resetAllMocks();
  });

  async function render() {
    await act(async () => {
      root.render(<ModelsPanel />);
    });
    await flush();
  }

  it('shows the studio model as active by default and switches to a user connection', async () => {
    vi.mocked(setActiveLlmConnection).mockResolvedValue({ active_connection_id: 'conn-1' });
    await render();

    const studioRadio = container.querySelector<HTMLInputElement>('input[value="studio"]')!;
    expect(studioRadio.checked).toBe(true);
    expect(container.textContent).toContain('studio-model');
    expect(container.textContent).toContain('gpt-test');
    expect(container.textContent).toContain('sk-…1234');

    const userRadio = container.querySelector<HTMLInputElement>('input[value="conn-1"]')!;
    await act(async () => {
      userRadio.click();
    });
    await flush();

    expect(setActiveLlmConnection).toHaveBeenCalledWith('conn-1');
    expect(container.querySelector<HTMLInputElement>('input[value="conn-1"]')!.checked).toBe(true);

    await act(async () => {
      container.querySelector<HTMLInputElement>('input[value="studio"]')!.click();
    });
    await flush();
    expect(setActiveLlmConnection).toHaveBeenCalledWith(null);
  });

  it('creates a connection from the form and applies presets', async () => {
    vi.mocked(createLlmConnection).mockResolvedValue(
      makeConnection({ id: 'conn-2', name: 'Z.ai', model: 'glm-4.7-flash' }),
    );
    await render();

    const preset = container.querySelector<HTMLSelectElement>('#llm-preset')!;
    await act(async () => {
      setValue(preset, 'zai');
    });
    expect(container.querySelector<HTMLInputElement>('#llm-base-url')!.value).toBe(
      'https://api.z.ai/api/paas/v4',
    );
    expect(container.querySelector<HTMLInputElement>('#llm-model')!.value).toBe('glm-4.7-flash');

    await act(async () => {
      setValue(container.querySelector<HTMLInputElement>('#llm-name')!, 'Z.ai');
      setValue(container.querySelector<HTMLInputElement>('#llm-api-key')!, 'sk-new-secret');
    });

    await act(async () => {
      container.querySelector('form')!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(createLlmConnection).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(createLlmConnection).mock.calls[0][0];
    expect(payload).toMatchObject({
      name: 'Z.ai',
      base_url: 'https://api.z.ai/api/paas/v4',
      model: 'glm-4.7-flash',
      api_key: 'sk-new-secret',
    });
    expect(container.textContent).toContain('Подключение «Z.ai» добавлено');
  });

  it('validates form fields before calling the API', async () => {
    await render();
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(createLlmConnection).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Укажите название подключения');
  });

  it('edits a connection without sending an empty api_key', async () => {
    vi.mocked(updateLlmConnection).mockResolvedValue(
      makeConnection({ name: 'Новое имя', model: 'gpt-2' }),
    );
    await render();

    const editButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Изменить',
    )!;
    await act(async () => {
      editButton.click();
    });
    expect(container.querySelector<HTMLInputElement>('#llm-name')!.value).toBe('Мой OpenRouter');
    expect(container.querySelector<HTMLInputElement>('#llm-api-key')!.value).toBe('');

    await act(async () => {
      setValue(container.querySelector<HTMLInputElement>('#llm-name')!, 'Новое имя');
      setValue(container.querySelector<HTMLInputElement>('#llm-model')!, 'gpt-2');
    });
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(updateLlmConnection).toHaveBeenCalledTimes(1);
    const [id, payload] = vi.mocked(updateLlmConnection).mock.calls[0];
    expect(id).toBe('conn-1');
    expect(payload).toMatchObject({ name: 'Новое имя', model: 'gpt-2' });
    expect(payload).not.toHaveProperty('api_key');
  });

  it('tests a saved connection and warns when tool calling is unsupported', async () => {
    vi.mocked(testLlmConnection).mockResolvedValue({
      ok: true,
      latency_ms: 120,
      model: 'gpt-test',
      supports_tools: false,
      error: null,
    });
    await render();

    const testButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Проверить',
    )!;
    await act(async () => {
      testButton.click();
    });
    await flush();

    expect(testLlmConnection).toHaveBeenCalledWith({ connection_id: 'conn-1' });
    expect(container.textContent).toContain('не поддерживает инструменты');
  });

  it('asks for confirmation before deleting and resets the active model to studio', async () => {
    vi.mocked(getLlmConnections).mockResolvedValue(
      response({ active_connection_id: 'conn-1', connections: [makeConnection({ is_active: true })] }),
    );
    vi.mocked(deleteLlmConnection).mockResolvedValue();
    await render();

    const deleteButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Удалить',
    )!;
    await act(async () => {
      deleteButton.click();
    });
    expect(deleteLlmConnection).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Удалить подключение «Мой OpenRouter»?');

    const confirm = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Удалить',
    )!;
    await act(async () => {
      confirm.click();
    });
    await flush();

    expect(deleteLlmConnection).toHaveBeenCalledWith('conn-1');
    expect(container.querySelector<HTMLInputElement>('input[value="studio"]')!.checked).toBe(true);
    expect(container.textContent).toContain('Активная модель — модель студии');
  });

  it('shows an error when loading fails and retries', async () => {
    vi.mocked(getLlmConnections)
      .mockRejectedValueOnce(new Error('Сервер недоступен'))
      .mockResolvedValueOnce(response());
    await render();
    expect(container.textContent).toContain('Сервер недоступен');

    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Повторить',
    )!;
    await act(async () => {
      retry.click();
    });
    await flush();
    expect(getLlmConnections).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Модель студии');
  });
});
