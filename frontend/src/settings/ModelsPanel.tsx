import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createLlmConnection,
  deleteLlmConnection,
  getLlmConnections,
  setActiveLlmConnection,
  testLlmConnection,
  updateLlmConnection,
} from '../api';
import type {
  JsonObject,
  LlmConnection,
  LlmConnectionInput,
  LlmConnectionsResponse,
  LlmConnectionTestResult,
} from '../api/types';
import styles from '../App.module.css';

type PresetId = 'custom' | 'openai' | 'openrouter' | 'zai' | 'ollama';

const PRESETS: Array<{ id: PresetId; label: string; baseUrl: string; model: string }> = [
  { id: 'custom', label: 'Другой OpenAI-совместимый провайдер', baseUrl: '', model: '' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: '' },
  { id: 'zai', label: 'Z.ai', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash' },
  { id: 'ollama', label: 'Ollama (локально)', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1' },
];

type Notice = { tone: 'ok' | 'error'; text: string };

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function describeTest(name: string, result: LlmConnectionTestResult): Notice {
  if (!result.ok) {
    return {
      tone: 'error',
      text: `Подключение «${name}» не прошло проверку: ${result.error ?? 'провайдер недоступен'}`,
    };
  }
  const latency = Number.isFinite(result.latency_ms) ? ` (${Math.round(result.latency_ms)} мс)` : '';
  if (result.supports_tools === false) {
    return {
      tone: 'ok',
      text: `Подключение «${name}» работает${latency}. Модель не поддерживает инструменты (tool calling) — действия ассистента с ней недоступны.`,
    };
  }
  return {
    tone: 'ok',
    text: `Подключение «${name}» работает${latency}. Tool calling поддерживается.`,
  };
}

function formatJson(value: JsonObject | null): string {
  return value ? JSON.stringify(value, null, 2) : '';
}

/**
 * Settings tab for BYOK LLM providers. The studio model from server env is
 * always available and is used until the user explicitly picks their own
 * connection.
 */
export function ModelsPanel() {
  const [data, setData] = useState<LlmConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [preset, setPreset] = useState<PresetId>('custom');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState('');
  const [maxTokens, setMaxTokens] = useState('');
  const [extraBody, setExtraBody] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formTest, setFormTest] = useState<LlmConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingForm, setTestingForm] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData(await getLlmConnections());
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setEditingId(null);
    setPreset('custom');
    setName('');
    setBaseUrl('');
    setApiKey('');
    setModel('');
    setTemperature('');
    setMaxTokens('');
    setExtraBody('');
    setFormError(null);
    setFormTest(null);
  }

  function startEdit(connection: LlmConnection) {
    setEditingId(connection.id);
    setPreset('custom');
    setName(connection.name);
    setBaseUrl(connection.base_url);
    setApiKey('');
    setModel(connection.model);
    setTemperature(connection.temperature === null ? '' : String(connection.temperature));
    setMaxTokens(connection.max_tokens === null ? '' : String(connection.max_tokens));
    setExtraBody(formatJson(connection.extra_body));
    setFormError(null);
    setFormTest(null);
    setNotice(null);
    setConfirmDeleteId(null);
  }

  function applyPreset(next: PresetId) {
    setPreset(next);
    const found = PRESETS.find((item) => item.id === next);
    if (!found || next === 'custom') return;
    if (found.baseUrl) setBaseUrl(found.baseUrl);
    if (found.model && !model.trim()) setModel(found.model);
  }

  function parseForm(): { input?: LlmConnectionInput; error?: string } {
    const cleanName = name.trim();
    if (!cleanName) return { error: 'Укажите название подключения' };
    const cleanUrl = baseUrl.trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return { error: 'base_url должен начинаться с http:// или https://' };
    }
    const cleanModel = model.trim();
    if (!cleanModel) return { error: 'Укажите идентификатор модели' };

    let parsedTemperature: number | null = null;
    if (temperature.trim() !== '') {
      parsedTemperature = Number(temperature.replace(',', '.'));
      if (!Number.isFinite(parsedTemperature) || parsedTemperature < 0 || parsedTemperature > 2) {
        return { error: 'temperature должна быть числом от 0 до 2' };
      }
    }

    let parsedMaxTokens: number | null = null;
    if (maxTokens.trim() !== '') {
      parsedMaxTokens = Number(maxTokens);
      if (
        !Number.isInteger(parsedMaxTokens) ||
        parsedMaxTokens < 1 ||
        parsedMaxTokens > 128_000
      ) {
        return { error: 'max_tokens должен быть целым числом от 1 до 128000' };
      }
    }

    let parsedExtraBody: JsonObject | null = null;
    if (extraBody.trim() !== '') {
      try {
        const value: unknown = JSON.parse(extraBody);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return { error: 'extra_body должен быть JSON-объектом' };
        }
        parsedExtraBody = value as JsonObject;
      } catch {
        return { error: 'extra_body должен быть корректным JSON-объектом' };
      }
    }

    const input: LlmConnectionInput = {
      name: cleanName,
      base_url: cleanUrl,
      model: cleanModel,
      temperature: parsedTemperature,
      max_tokens: parsedMaxTokens,
      extra_body: parsedExtraBody,
    };
    const cleanKey = apiKey.trim();
    if (cleanKey) input.api_key = cleanKey;
    return { input };
  }

  async function selectConnection(connectionId: string | null) {
    if (!data || busy || data.active_connection_id === connectionId) return;
    setBusy('select');
    setNotice(null);
    try {
      const result = await setActiveLlmConnection(connectionId);
      const selected = data.connections.find((item) => item.id === connectionId);
      setData({
        ...data,
        active_connection_id: result.active_connection_id,
        connections: data.connections.map((item) => ({
          ...item,
          is_active: item.id === result.active_connection_id,
        })),
      });
      setNotice({
        tone: 'ok',
        text: result.active_connection_id
          ? `Активная модель: «${selected?.name ?? 'своё подключение'}». Она используется в чате и действиях ассистента.`
          : 'Активная модель: модель студии.',
      });
    } catch (error) {
      setNotice({ tone: 'error', text: `Не удалось выбрать модель: ${errorMessage(error)}` });
    } finally {
      setBusy(null);
    }
  }

  async function testSaved(connection: LlmConnection) {
    if (busy) return;
    setBusy(`test:${connection.id}`);
    setNotice(null);
    try {
      const result = await testLlmConnection({ connection_id: connection.id });
      setNotice(describeTest(connection.name, result));
    } catch (error) {
      setNotice({
        tone: 'error',
        text: `Проверка «${connection.name}»: ${errorMessage(error)}`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function confirmDelete(connection: LlmConnection) {
    if (busy) return;
    setBusy(`delete:${connection.id}`);
    setNotice(null);
    try {
      await deleteLlmConnection(connection.id);
      setData((previous) =>
        previous
          ? {
              ...previous,
              connections: previous.connections.filter((item) => item.id !== connection.id),
              active_connection_id:
                previous.active_connection_id === connection.id
                  ? null
                  : previous.active_connection_id,
            }
          : previous,
      );
      if (editingId === connection.id) resetForm();
      setConfirmDeleteId(null);
      setNotice({
        tone: 'ok',
        text:
          data?.active_connection_id === connection.id
            ? `Подключение «${connection.name}» удалено. Активная модель — модель студии.`
            : `Подключение «${connection.name}» удалено.`,
      });
    } catch (error) {
      setNotice({
        tone: 'error',
        text: `Не удалось удалить «${connection.name}»: ${errorMessage(error)}`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function submitForm(event: FormEvent) {
    event.preventDefault();
    const parsed = parseForm();
    if (parsed.error || !parsed.input) {
      setFormError(parsed.error ?? 'Проверьте поля формы');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editingId) {
        const saved = await updateLlmConnection(editingId, parsed.input);
        setData((previous) =>
          previous
            ? {
                ...previous,
                connections: previous.connections.map((item) =>
                  item.id === saved.id ? saved : item,
                ),
              }
            : previous,
        );
        resetForm();
        setNotice({ tone: 'ok', text: `Подключение «${saved.name}» обновлено.` });
      } else {
        const saved = await createLlmConnection(parsed.input);
        setData((previous) =>
          previous
            ? { ...previous, connections: [...previous.connections, saved] }
            : previous,
        );
        resetForm();
        setNotice({
          tone: 'ok',
          text: `Подключение «${saved.name}» добавлено. Выберите его в списке активной модели.`,
        });
      }
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function testForm() {
    const parsed = parseForm();
    if (parsed.error || !parsed.input) {
      setFormError(parsed.error ?? 'Проверьте поля формы');
      return;
    }
    setTestingForm(true);
    setFormError(null);
    setFormTest(null);
    try {
      const result = await testLlmConnection({
        ...parsed.input,
        ...(editingId ? { connection_id: editingId } : {}),
      });
      setFormTest(result);
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setTestingForm(false);
    }
  }

  const editing = data?.connections.find((item) => item.id === editingId) ?? null;

  return (
    <section className={styles.settings} aria-labelledby="models-title">
      <h1 id="models-title">Модели ИИ</h1>
      <p>
        По умолчанию используется модель студии. Можно подключить своего
        OpenAI-совместимого провайдера и выбрать его активным — он будет
        использоваться в чате и действиях ассистента.
      </p>

      {loading && (
        <p role="status">Загрузка подключений…</p>
      )}

      {!loading && loadError && (
        <div className={styles.modelNotice} data-tone="error" role="alert">
          Не удалось загрузить подключения: {loadError}
          <div className={styles.modelActions}>
            <button type="button" onClick={() => void load()}>
              Повторить
            </button>
          </div>
        </div>
      )}

      {!loading && !loadError && data && (
        <>
          <fieldset>
            <legend>Активная модель</legend>
            <div
              className={styles.modelList}
              role="radiogroup"
              aria-label="Активная модель"
            >
              <div
                className={styles.modelOption}
                data-active={data.active_connection_id === null ? 'true' : undefined}
              >
                <label className={styles.modelOptionMain}>
                  <input
                    type="radio"
                    name="active-llm"
                    value="studio"
                    checked={data.active_connection_id === null}
                    disabled={busy !== null}
                    onChange={() => void selectConnection(null)}
                  />
                  <span className={styles.modelOptionText}>
                    <strong>Модель студии</strong>
                    <small>
                      {data.studio.model}
                      {data.studio.enabled
                        ? ' · настройки сервера'
                        : ' · ИИ-слой выключен на сервере'}
                    </small>
                  </span>
                </label>
              </div>

              {data.connections.map((connection) => (
                <div
                  key={connection.id}
                  className={styles.modelOption}
                  data-active={connection.is_active ? 'true' : undefined}
                >
                  <label className={styles.modelOptionMain}>
                    <input
                      type="radio"
                      name="active-llm"
                      value={connection.id}
                      checked={connection.is_active}
                      disabled={busy !== null}
                      onChange={() => void selectConnection(connection.id)}
                    />
                    <span className={styles.modelOptionText}>
                      <strong>{connection.name}</strong>
                      <small>
                        {connection.model} · {connection.base_url}
                      </small>
                      <code className={styles.modelKey}>
                        {connection.has_api_key
                          ? connection.api_key_masked ?? 'ключ сохранён'
                          : 'без API-ключа'}
                      </code>
                    </span>
                  </label>

                  {confirmDeleteId === connection.id ? (
                    <div className={styles.modelActions} role="group" aria-label="Подтверждение удаления">
                      <span className={styles.modelHint}>
                        Удалить подключение «{connection.name}»?
                      </span>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void confirmDelete(connection)}
                      >
                        Удалить
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Отмена
                      </button>
                    </div>
                  ) : (
                    <div className={styles.modelActions}>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void testSaved(connection)}
                      >
                        {busy === `test:${connection.id}` ? 'Проверяю…' : 'Проверить'}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => startEdit(connection)}
                      >
                        Изменить
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setNotice(null);
                          setConfirmDeleteId(connection.id);
                        }}
                      >
                        Удалить
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {notice && (
              <p
                className={styles.modelNotice}
                data-tone={notice.tone}
                role={notice.tone === 'error' ? 'alert' : 'status'}
              >
                {notice.text}
              </p>
            )}
          </fieldset>

          <form className={styles.modelForm} onSubmit={(event) => void submitForm(event)} noValidate>
            <fieldset>
              <legend>{editing ? `Изменить подключение «${editing.name}»` : 'Добавить своего провайдера'}</legend>

              {!editing && (
                <label className={styles.modelField} htmlFor="llm-preset">
                  <span>Провайдер</span>
                  <select
                    id="llm-preset"
                    value={preset}
                    onChange={(event) => applyPreset(event.target.value as PresetId)}
                  >
                    {PRESETS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className={styles.modelField} htmlFor="llm-name">
                <span>Название</span>
                <input
                  id="llm-name"
                  name="name"
                  value={name}
                  maxLength={128}
                  placeholder="Например, Мой OpenRouter"
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <label className={styles.modelField} htmlFor="llm-base-url">
                <span>Base URL (OpenAI-совместимый, обычно заканчивается на /v1)</span>
                <input
                  id="llm-base-url"
                  name="base_url"
                  value={baseUrl}
                  maxLength={512}
                  placeholder="https://api.openai.com/v1"
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </label>

              <label className={styles.modelField} htmlFor="llm-api-key">
                <span>API-ключ</span>
                <input
                  id="llm-api-key"
                  name="api_key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  maxLength={4096}
                  placeholder={
                    editing && editing.has_api_key
                      ? 'Оставьте пустым, чтобы не менять ключ'
                      : 'Оставьте пустым для локального провайдера'
                  }
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </label>

              <label className={styles.modelField} htmlFor="llm-model">
                <span>Модель</span>
                <input
                  id="llm-model"
                  name="model"
                  value={model}
                  maxLength={256}
                  placeholder="gpt-4o-mini"
                  onChange={(event) => setModel(event.target.value)}
                />
              </label>

              <details className={styles.modelDetails}>
                <summary>Дополнительно</summary>
                <div className={styles.modelRow}>
                  <label className={styles.modelField} htmlFor="llm-temperature">
                    <span>temperature (0–2)</span>
                    <input
                      id="llm-temperature"
                      name="temperature"
                      inputMode="decimal"
                      value={temperature}
                      placeholder="как у студии"
                      onChange={(event) => setTemperature(event.target.value)}
                    />
                  </label>
                  <label className={styles.modelField} htmlFor="llm-max-tokens">
                    <span>max_tokens</span>
                    <input
                      id="llm-max-tokens"
                      name="max_tokens"
                      inputMode="numeric"
                      value={maxTokens}
                      placeholder="как у студии"
                      onChange={(event) => setMaxTokens(event.target.value)}
                    />
                  </label>
                </div>
                <label className={styles.modelField} htmlFor="llm-extra-body">
                  <span>extra_body · JSON-объект (например, отключение thinking)</span>
                  <textarea
                    id="llm-extra-body"
                    name="extra_body"
                    rows={3}
                    value={extraBody}
                    placeholder={'{"thinking": {"type": "disabled"}}'}
                    onChange={(event) => setExtraBody(event.target.value)}
                  />
                </label>
              </details>

              {formError && <p role="alert">{formError}</p>}

              {formTest && (
                <p
                  className={styles.modelNotice}
                  data-tone={formTest.ok ? (formTest.supports_tools === false ? 'error' : 'ok') : 'error'}
                  role="status"
                >
                  {describeTest(name.trim() || 'Новое подключение', formTest).text}
                </p>
              )}

              <div className={styles.modelActions}>
                <button type="submit" disabled={saving || testingForm}>
                  {saving ? 'Сохраняю…' : editing ? 'Сохранить изменения' : 'Добавить подключение'}
                </button>
                <button
                  type="button"
                  disabled={saving || testingForm}
                  onClick={() => void testForm()}
                >
                  {testingForm ? 'Проверяю…' : 'Проверить подключение'}
                </button>
                {editing && (
                  <button type="button" disabled={saving || testingForm} onClick={resetForm}>
                    Отмена
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        </>
      )}
    </section>
  );
}
