import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  createDataExplorerSessionFromFile,
  createDataExplorerSessionFromFixture,
  getDataExplorerSession,
  runtimeHandoff,
  saveDataExplorerConfig,
} from '../../api';
import type { DataExplorerSession } from '../../api/types';
import type { Inspection } from '../../renderer/schema';
import { SchemaRenderer, type UIAction } from '../../renderer/SchemaRenderer';
import { MiniAppScaffold } from '../MiniAppScaffold';
import shared from '../apps.module.css';
import {
  describeError,
  toMiniAppSession,
  type MiniAppInspectEvent,
  type MiniAppProps,
  type MiniAppSession,
} from '../types';
import styles from './data-explorer.module.css';
import {
  applyConfigAction,
  buildDataExplorerSchema,
  cloneConfig,
  configFromPayload,
  configsEqual,
  datasetFilename,
  readDataset,
  toApiConfiguration,
} from './schema';

const FIXTURES = ['sales.csv', 'sales.json'] as const;

function isVersionConflict(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 409;
  return typeof error === 'object' && error !== null
    && 'status' in error && (error as { status?: unknown }).status === 409;
}

export function DataExplorerApp(props: MiniAppProps) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function launch(request: () => Promise<DataExplorerSession>) {
    setLaunching(true);
    setLaunchError(null);
    try {
      const view = await request();
      props.onSessionChange(
        toMiniAppSession('data-explorer', view, props.conversationId),
      );
    } catch (error) {
      setLaunchError(describeError(error));
    } finally {
      setLaunching(false);
    }
  }

  function launchFixture(fixture: (typeof FIXTURES)[number]) {
    void launch(() =>
      createDataExplorerSessionFromFixture(fixture, props.conversationId),
    );
  }

  function launchFile(file: File | null) {
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (extension !== 'csv' && extension !== 'json') {
      setLaunchError('Поддерживаются только файлы .csv и .json');
      if (fileInput.current) fileInput.current.value = '';
      return;
    }
    if (fileInput.current) fileInput.current.value = '';
    void launch(() =>
      createDataExplorerSessionFromFile(file, props.conversationId),
    );
  }

  if (!props.session) {
    return (
      <MiniAppScaffold
        appId="data-explorer"
        title="Открыть Data Explorer"
        hint="Загрузите CSV/JSON или запустите готовую фикстуру с продажами."
        session={null}
        launching={launching}
        launchError={launchError}
        onHandoff={props.onHandoff}
        onInspect={props.onInspect}
        launchControls={<>
          <label className={shared.fileField}>
            Файл данных (.csv / .json)
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.json"
              disabled={launching}
              onChange={(event) => launchFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <div className={shared.controls}>
            {FIXTURES.map((fixture) => (
              <button
                key={fixture}
                type="button"
                disabled={launching}
                onClick={() => launchFixture(fixture)}
              >
                Фикстура {fixture}
              </button>
            ))}
          </div>
        </>}
      />
    );
  }

  return (
    <DataExplorerSessionView
      key={props.session.session_id}
      {...props}
      session={props.session}
    />
  );
}

type SessionProps = MiniAppProps & { session: MiniAppSession };

function DataExplorerSessionView(props: SessionProps) {
  const { session } = props;
  const dataset = useMemo(() => readDataset(session.data), [session.data]);
  const filename = useMemo(() => datasetFilename(session.payload), [session.payload]);
  const initialConfig = useMemo(() => configFromPayload(session.payload), [session.payload]);

  const [config, setConfig] = useState(() => cloneConfig(initialConfig));
  const [savedConfig, setSavedConfig] = useState(() => cloneConfig(initialConfig));
  const [savedVersion, setSavedVersion] = useState(session.state_version);
  const [showFilters, setShowFilters] = useState(false);

  const [saving, setSaving] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  const [reloading, setReloading] = useState(false);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dirty = !configsEqual(config, savedConfig);
  const view = useMemo(
    () => buildDataExplorerSchema({
      filename,
      stateVersion: savedVersion,
      sourceRows: dataset.rows,
      columns: dataset.columns,
      config,
      showFilters,
      dirty,
    }),
    [filename, savedVersion, dataset.rows, dataset.columns, config, showFilters, dirty],
  );

  const inspect = props.onInspect;
  const handleSchemaInspection = useCallback((inspection: Inspection) => {
    const event: MiniAppInspectEvent = { kind: 'schema', appId: 'data-explorer', inspection };
    inspect(event);
  }, [inspect]);

  /** Saves the current configuration; returns the fresh view or null on error. */
  async function persist(force: boolean): Promise<DataExplorerSession | null> {
    if (!force && !dirty) return null;
    setSaving(true);
    setSaveError(null);
    setConflict(false);
    setReloadError(null);
    setNotice(null);
    try {
      const view = await saveDataExplorerConfig(
        session.session_id,
        savedVersion,
        toApiConfiguration(config),
      );
      props.onSessionChange(
        toMiniAppSession('data-explorer', view, props.conversationId),
      );
      setSavedVersion(view.state.state_version);
      setSavedConfig(cloneConfig(config));
      setActionError(null);
      return view;
    } catch (error) {
      if (isVersionConflict(error)) {
        setConflict(true);
        setSaveError(
          'Конфликт версий: сессия уже изменена. Загрузите актуальную версию — '
          + 'несохранённые локальные изменения будут потеряны.',
        );
      } else {
        setSaveError(describeError(error));
      }
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    const saved = await persist(true);
    if (saved) setNotice(`Конфигурация сохранена: версия ${saved.state.state_version}.`);
  }

  async function handleHandoff() {
    if (handingOff) return;
    setHandingOff(true);
    setHandoffError(null);
    setActionError(null);
    setNotice(null);
    try {
      let version = savedVersion;
      if (!configsEqual(config, savedConfig)) {
        const saved = await persist(true);
        if (!saved) return;
        version = saved.state.state_version;
      }
      const result = await runtimeHandoff({
        app_id: 'data-explorer',
        session_id: session.session_id,
        version,
      });
      props.onHandoff(result);
      setNotice(`Итог передан в чат: версия ${version}.`);
    } catch (error) {
      setHandoffError(describeError(error));
    } finally {
      setHandingOff(false);
    }
  }

  async function handleReload() {
    setReloading(true);
    setReloadError(null);
    setSaveError(null);
    setConflict(false);
    setNotice(null);
    try {
      const fresh = await getDataExplorerSession(session.session_id);
      props.onSessionChange(
        toMiniAppSession('data-explorer', fresh, props.conversationId),
      );
      const freshConfig = configFromPayload(fresh.state.payload);
      setConfig(freshConfig);
      setSavedConfig(cloneConfig(freshConfig));
      setSavedVersion(fresh.state.state_version);
      setActionError(null);
      setHandoffError(null);
      setNotice(`Загружена актуальная версия ${fresh.state.state_version}.`);
    } catch (error) {
      setReloadError(describeError(error));
    } finally {
      setReloading(false);
    }
  }

  function handleAction(action: UIAction) {
    const event: MiniAppInspectEvent = { kind: 'action', appId: 'data-explorer', action };
    props.onInspect(event);
    setActionError(null);
    setNotice(null);

    const result = applyConfigAction(config, action, {
      categoryColumn: view.profile.categoryColumn,
      stringColumns: view.profile.stringColumns,
      numericColumns: view.profile.numericColumns,
    });
    if (!result.handled) return;
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setConfig(result.config);
  }

  return (
    <section className={styles.explorer} aria-label="Data Explorer: сессия">
      <div className={shared.sessionBar}>
        <span>Сессия</span>
        <code>{session.session_id}</code>
        <span className={shared.version}>state_version {savedVersion}</span>
        <span className={dirty ? styles.unsaved : styles.saved}>
          {dirty ? 'Есть несохранённые изменения' : 'Конфигурация сохранена'}
        </span>
      </div>

      <div className={styles.toolbar}>
        <button
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters(open => !open)}
        >
          {showFilters ? 'Скрыть фильтры' : 'Фильтры'}
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || handingOff}
        >
          {saving ? 'Сохраняю…' : 'Сохранить конфигурацию'}
        </button>
        <button
          type="button"
          className={styles.primary}
          onClick={() => void handleHandoff()}
          disabled={saving || handingOff}
        >
          {handingOff ? 'Возвращаю итог…' : 'Вернуть итог в чат'}
        </button>
      </div>

      {notice && <p className={shared.status} role="status">{notice}</p>}
      {actionError && <p className={shared.error} role="alert">{actionError}</p>}
      {saveError && <p className={shared.error} role="alert">{saveError}</p>}
      {conflict && (
        <div className={styles.conflict}>
          <p>Локальные изменения не сохранены, потому что версия на сервере новее.</p>
          <button
            type="button"
            onClick={() => void handleReload()}
            disabled={reloading}
          >
            {reloading ? 'Загружаю…' : 'Загрузить актуальную версию'}
          </button>
        </div>
      )}
      {reloadError && <p className={shared.error} role="alert">{reloadError}</p>}
      {handoffError && <p className={shared.error} role="alert">{handoffError}</p>}

      {dataset.columns.length === 0 && (
        <p className={shared.error} role="alert">
          В сессии нет исходных данных для локального пересчёта.
        </p>
      )}

      <SchemaRenderer
        schema={view.schema}
        onAction={handleAction}
        onInspect={handleSchemaInspection}
      />
    </section>
  );
}
