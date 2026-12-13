import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { ExplorerCanvas } from './ExplorerCanvas';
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

    if (action.action === 'canvas_clear_what_if') {
      setConfig(previous => ({ ...previous, what_if: null }));
      return;
    }

    const result = applyConfigAction(config, action, {
      categoryColumn: view.profile.categoryColumn,
      stringColumns: view.profile.stringColumns,
      numericColumns: view.profile.numericColumns,
      baseRows: dataset.rows,
    });
    if (!result.handled) return;
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setConfig(result.config);
    if (result.notice) setNotice(result.notice);
  }

  function exportSnapshot() {
    const snapshot = {
      app_id: 'data-explorer',
      session_id: session.session_id,
      state_version: savedVersion,
      filename,
      configuration: toApiConfiguration(config),
      aggregates: view.aggregates,
      rows: view.table.rows,
    };
    try {
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${filename || 'data'}.snapshot.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNotice('Снимок данных экспортирован.');
    } catch {
      setNotice('Не удалось создать файл экспорта.');
    }
  }

  const lastCommandId = useRef<number | null>(props.command?.id ?? null);
  useEffect(() => {
    const command = props.command;
    if (!command || command.id === lastCommandId.current) return;
    lastCommandId.current = command.id;
    if (command.kind === 'save') {
      void handleSave();
    } else {
      exportSnapshot();
    }
  }, [props.command]); // handlers read the current session/config render.

  useEffect(() => {
    const sum = Object.entries(view.aggregates.sums)[0] ?? null;
    props.onStatus?.('data-explorer', {
      metrics: [
        { label: 'Rows', value: String(view.aggregates.count), tone: 'accent' },
        ...(sum ? [{ label: `Σ ${sum[0]}`, value: String(sum[1]) }] : []),
        { label: 'Groups', value: String(view.aggregates.groups.length) },
        ...(config.what_if
          ? [{
            label: 'What-if',
            value: `${config.what_if.column} × ${config.what_if.value}`,
            tone: 'warning' as const,
          }]
          : []),
      ],
    });
  }, [view.aggregates, config.what_if, props.onStatus]);

  useEffect(() => () => {
    props.onStatus?.('data-explorer', null);
  }, [props.onStatus]);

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

      {dataset.columns.length > 0 && (
        <ExplorerCanvas
          filename={filename}
          view={view}
          config={config}
          mode={props.displayMode === 'alternate' ? 'chart' : 'table'}
          onAction={handleAction}
        />
      )}

      <div className={styles.formsBlock}>
        <button
          type="button"
          className={styles.formsToggle}
          aria-expanded={showFilters}
          aria-controls="explorer-forms"
          onClick={() => setShowFilters((value) => !value)}
        >
          <span className={styles.formsChevron} data-open={showFilters ? 'true' : 'false'} aria-hidden="true">›</span>
          Фильтры, What-If и действия
        </button>
        {showFilters && (
          <div id="explorer-forms" className={styles.formsPanel}>
            <SchemaRenderer
              schema={view.schema}
              onAction={handleAction}
              onInspect={handleSchemaInspection}
            />
          </div>
        )}
      </div>
    </section>
  );
}
