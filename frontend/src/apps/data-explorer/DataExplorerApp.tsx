import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  confirmDataExplorer,
  createDataExplorerSessionFromFile,
  createDataExplorerSessionFromFixture,
  getDataExplorerAudit,
  getDataExplorerSession,
  requestDataExplorerAction,
  runtimeHandoff,
  saveDataExplorerConfig,
} from '../../api';
import type {
  AuditEvent,
  DataExplorerConfirmation,
  DataExplorerCriticalAction,
  DataExplorerSession,
} from '../../api/types';
import type { Inspection } from '../../renderer/schema';
import { SchemaRenderer, type UIAction } from '../../renderer/SchemaRenderer';
import { ActionsMenu } from '../ActionsMenu';
import { FormModal } from '../FormModal';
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
  buildDataExplorerPanel,
  buildDataExplorerSchema,
  cloneConfig,
  configFromPayload,
  configsEqual,
  datasetFilename,
  profileColumns,
  readDataset,
  toApiConfiguration,
  type DataExplorerPanel,
} from './schema';

const FIXTURES = ['sales.csv', 'sales.json'] as const;

/** Heading over the form opened from the tools row. */
const PANEL_TITLES: Record<DataExplorerPanel, string> = {
  category: 'Категория',
  'group-by': 'Группировка',
  'what-if': 'What-If сценарий',
  reset: 'Сбросить настройки',
};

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
  /** The one form opened from the tools row (it sits right above the table). */
  const [panel, setPanel] = useState<DataExplorerPanel | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    id: string;
    action: DataExplorerCriticalAction;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [auditOpen, setAuditOpen] = useState(false);

  // Errors are scoped to the open form; a new panel starts clean.
  useEffect(() => {
    if (panel) setActionError(null);
  }, [panel]);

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
  /** The `=` filter on a string column is the "category" control in the UI. */
  const categoryFilter = config.filters.find(
    (item) => item.operator === 'eq' && typeof item.value === 'string',
  );
  const view = useMemo(
    () => buildDataExplorerSchema({
      filename,
      stateVersion: savedVersion,
      sourceRows: dataset.rows,
      columns: dataset.columns,
      config,
      showFilters: false,
      dirty,
    }),
    [filename, savedVersion, dataset.rows, dataset.columns, config, dirty],
  );

  const panelSchema = useMemo(
    () => (panel
      ? {
        schema_version: '1.0' as const,
        app_id: 'data-explorer',
        nodes: [buildDataExplorerPanel(
          panel,
          { filename, stateVersion: savedVersion, sourceRows: dataset.rows, columns: dataset.columns, config, showFilters: false, dirty },
          profileColumns(dataset.columns, dataset.rows),
        )],
      }
      : null),
    [panel, filename, savedVersion, dataset.rows, dataset.columns, config, dirty],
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

  /** Adopts a server view; `resetLocal` also discards the local draft. */
  function adoptView(view: DataExplorerSession, resetLocal: boolean) {
    props.onSessionChange(
      toMiniAppSession('data-explorer', view, props.conversationId),
    );
    const nextConfig = configFromPayload(view.state.payload);
    setSavedVersion(view.state.state_version);
    setSavedConfig(cloneConfig(nextConfig));
    if (resetLocal) setConfig(cloneConfig(nextConfig));
    setActionError(null);
  }

  async function refreshAudit(sessionId: string) {
    try {
      const audit = await getDataExplorerAudit(sessionId);
      setAuditEvents(audit.events.slice(-6).reverse());
    } catch {
      // Audit is supplementary; a failed refresh must not block the explorer.
    }
  }

  function downloadExport(confirmation: DataExplorerConfirmation | null | undefined) {
    const exported = confirmation?.export;
    const payload = exported?.payload ?? exported ?? confirmation ?? {};
    const baseName = exported?.filename || filename || 'data';
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${baseName}.snapshot.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setNotice('Не удалось создать файл экспорта.');
    }
  }

  /**
   * Critical actions (reset and export) are server-gated: the server records a
   * pending audit event and applies nothing until the user confirms.
   */
  async function requestCriticalAction(action: DataExplorerCriticalAction) {
    if (confirming || saving || handingOff) return;
    if (action === 'export' && dirty) {
      setActionError('Сначала сохраните конфигурацию.');
      return;
    }
    setActionError(null);
    setNotice(null);
    setConflict(false);
    setSaveError(null);
    try {
      const view = await requestDataExplorerAction(
        session.session_id,
        savedVersion,
        action,
      );
      if (view.confirmation?.id) {
        setPendingConfirmation({ id: view.confirmation.id, action });
        return;
      }
      // Defensive fallback for a server that applies the action directly.
      adoptView(view, action === 'reset_configuration');
      if (action === 'export') downloadExport(view.confirmation);
      setNotice(
        action === 'reset_configuration'
          ? `Настройки сброшены: версия ${view.state.state_version}.`
          : 'Снимок данных экспортирован.',
      );
    } catch (error) {
      if (isVersionConflict(error)) {
        setConflict(true);
        setSaveError(
          'Конфликт версий: сессия уже изменена. Загрузите актуальную версию — '
          + 'несохранённые локальные изменения будут потеряны.',
        );
      } else {
        setActionError(describeError(error));
      }
    }
  }

  async function decideCriticalAction(decision: 'approve' | 'reject') {
    if (!pendingConfirmation || confirming) return;
    const { id, action } = pendingConfirmation;
    setConfirming(true);
    setActionError(null);
    setNotice(null);
    try {
      const view = await confirmDataExplorer(
        session.session_id,
        id,
        decision,
        savedVersion,
      );
      setPendingConfirmation(null);
      if (decision === 'approve') {
        adoptView(view, action === 'reset_configuration');
        if (action === 'reset_configuration') {
          setNotice(`Настройки сброшены: версия ${view.state.state_version}.`);
        } else {
          downloadExport(view.confirmation);
          setNotice(`Снимок экспортирован: версия ${view.state.state_version}.`);
        }
      } else {
        adoptView(view, false);
        setNotice('Действие отклонено.');
      }
      void refreshAudit(session.session_id);
    } catch (error) {
      if (isVersionConflict(error)) {
        setPendingConfirmation(null);
        setConflict(true);
        setSaveError(
          'Конфликт версий: сессия уже изменена. Загрузите актуальную версию — '
          + 'несохранённые локальные изменения будут потеряны.',
        );
      } else {
        setActionError(describeError(error));
      }
    } finally {
      setConfirming(false);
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
    // The toolbar buttons and the form panels share the same handlers.
    if (action.action === 'export') {
      void requestCriticalAction('export');
      return;
    }
    if (action.action === 'reset') {
      void requestCriticalAction('reset_configuration');
      return;
    }
    if (action.action === 'handoff') {
      void handleHandoff();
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
    // Forms that finish their job close themselves; pickers stay open until
    // the user presses their own submit button.
    if (action.action === 'apply_what_if' || action.action === 'reset') {
      setPanel(null);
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
      void requestCriticalAction('export');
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
        <ActionsMenu
          label="Ещё"
          items={[
            {
              id: 'export',
              label: 'Экспорт снимка',
              hint: dirty
                ? 'Сначала сохраните конфигурацию'
                : 'Скачать JSON с текущими данными (с подтверждением)',
              disabled: dirty,
              onSelect: () => void requestCriticalAction('export'),
            },
            {
              id: 'reset',
              label: 'Сбросить настройки',
              hint: 'Вернуть фильтры, группировку и what-if к исходным (с подтверждением)',
              danger: true,
              onSelect: () => void requestCriticalAction('reset_configuration'),
            },
            ...(auditEvents.length > 0
              ? [{
                id: 'audit',
                label: `Аудит · ${auditEvents.length}`,
                hint: 'Журнал подтверждений сессии',
                onSelect: () => setAuditOpen(true),
              }]
              : []),
          ]}
        />
      </div>

      {/* Filtering, grouping and derived columns live on the table they change. */}
      <div className={styles.toolRow}>
        <div className={styles.toolGroups}>
          <span className={styles.toolGroup}>
            <span className={styles.toolGroupLabel}>Фильтр</span>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'category'}
              onClick={() => setPanel((value) => (value === 'category' ? null : 'category'))}
            >
              {categoryFilter?.value ?? 'Категория'}
            </button>
            <button
              type="button"
              className={styles.toolButton}
              aria-expanded={panel === 'group-by'}
              onClick={() => setPanel((value) => (value === 'group-by' ? null : 'group-by'))}
            >
              Группировка: {config.group_by ?? 'нет'}
            </button>
          </span>
        </div>
      </div>

      {panelSchema && panel && (
        <FormModal
          open
          eyebrow="Data Explorer"
          title={PANEL_TITLES[panel]}
          size="wide"
          panel={panel}
          error={actionError}
          onClose={() => setPanel(null)}
        >
          <SchemaRenderer
            schema={panelSchema}
            onAction={handleAction}
            onInspect={handleSchemaInspection}
          />
        </FormModal>
      )}

      {pendingConfirmation && (
        <FormModal
          open
          eyebrow="Confirmation Gate"
          title={pendingConfirmation.action === 'reset_configuration'
            ? 'Сбросить настройки?'
            : 'Экспортировать снимок?'}
          busy={confirming}
          onClose={() => {
            if (!confirming) setPendingConfirmation(null);
          }}
          footer={
            <>
              <button
                type="button"
                onClick={() => void decideCriticalAction('reject')}
                disabled={confirming}
                data-autofocus
              >
                Отклонить
              </button>
              <button
                type="button"
                className={styles.primary}
                data-variant="primary"
                disabled={confirming}
                onClick={() => void decideCriticalAction('approve')}
              >
                {pendingConfirmation.action === 'reset_configuration'
                  ? 'Сбросить'
                  : 'Экспортировать'}
              </button>
            </>
          }
        >
          <p>
            {pendingConfirmation.action === 'reset_configuration'
              ? 'Фильтры, группировка и what-if будут сброшены к исходным. '
                + 'Исходные данные не изменятся, но версия состояния увеличится.'
              : 'Будет скачан JSON с сохранённой конфигурацией и строками. '
                + 'Исходные данные и сохранённая конфигурация не изменятся.'}
          </p>
        </FormModal>
      )}

      {auditOpen && auditEvents.length > 0 && (
        <FormModal
          open
          eyebrow="Audit"
          title="Аудит подтверждений"
          size="wide"
          onClose={() => setAuditOpen(false)}
        >
          <pre className={styles.json}>{JSON.stringify(auditEvents, null, 2)}</pre>
        </FormModal>
      )}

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
    </section>
  );
}
