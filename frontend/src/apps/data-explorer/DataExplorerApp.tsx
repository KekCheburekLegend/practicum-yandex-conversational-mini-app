import { useRef, useState } from 'react';
import {
  createDataExplorerSessionFromFile,
  createDataExplorerSessionFromFixture,
} from '../../api';
import type { DataExplorerSession } from '../../api/types';
import type { UIAction } from '../../renderer/SchemaRenderer';
import styles from '../apps.module.css';
import { MiniAppScaffold } from '../MiniAppScaffold';
import {
  describeError,
  toMiniAppSession,
  type MiniAppProps,
} from '../types';

const FIXTURES = ['sales.csv', 'sales.json'] as const;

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

  function handleAction(action: UIAction) {
    // TODO(data-explorer): translate filters/what-if actions into
    // DataExplorerConfiguration and persist them via saveDataExplorerConfig.
    void action;
  }

  return (
    <MiniAppScaffold
      appId="data-explorer"
      title="Открыть Data Explorer"
      hint="Загрузите CSV/JSON или запустите готовую фикстуру с продажами."
      session={props.session}
      launching={launching}
      launchError={launchError}
      onHandoff={props.onHandoff}
      onInspect={props.onInspect}
      onAction={handleAction}
      launchControls={<>
        <label className={styles.fileField}>
          Файл данных (.csv / .json)
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.json"
            disabled={launching}
            onChange={(event) => launchFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <div className={styles.controls}>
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
