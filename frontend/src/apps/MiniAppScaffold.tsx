import { useCallback, useState, type ReactNode } from 'react';
import { runtimeHandoff } from '../api';
import type { AppId } from '../api/types';
import type { Inspection } from '../renderer/schema';
import { SchemaRenderer, type UIAction } from '../renderer/SchemaRenderer';
import styles from './apps.module.css';
import { appIconName, StudioIcon } from '../StudioIcon';
import {
  describeError,
  type MiniAppInspectEvent,
  type MiniAppSession,
} from './types';

type Props = {
  appId: AppId;
  title: string;
  hint: string;
  session: MiniAppSession | null;
  launching: boolean;
  launchError: string | null;
  launchControls: ReactNode;
  onHandoff: (result: unknown) => void;
  onInspect: (value: unknown) => void;
  /** App-specific action bridge (placeholders log only for now). */
  onAction?: (action: UIAction) => void;
};

/**
 * Shared scaffolding for the three mini-app hosts: launch empty state, server
 * schema rendering, session version and the runtime handoff button.
 */
export function MiniAppScaffold({
  appId,
  title,
  hint,
  session,
  launching,
  launchError,
  launchControls,
  onHandoff,
  onInspect,
  onAction,
}: Props) {
  const [handingOff, setHandingOff] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  const handleAction = (action: UIAction) => {
    const event: MiniAppInspectEvent = { kind: 'action', appId, action };
    onInspect(event);
    console.info(`[${appId}] action`, action);
    onAction?.(action);
  };

  const handleSchemaInspection = useCallback(
    (inspection: Inspection) => {
      const event: MiniAppInspectEvent = { kind: 'schema', appId, inspection };
      onInspect(event);
    },
    [appId, onInspect],
  );

  async function handoff() {
    if (!session) return;
    setHandingOff(true);
    setHandoffError(null);
    try {
      const result = await runtimeHandoff({
        app_id: appId,
        session_id: session.session_id,
        version: session.state_version,
      });
      onHandoff(result);
    } catch (error) {
      setHandoffError(describeError(error));
    } finally {
      setHandingOff(false);
    }
  }

  if (!session) {
    return (
      <section className={styles.empty} aria-label={`Запуск ${title}`}>
        <span className={styles.emptyIcon}><StudioIcon name={appIconName(appId)} /></span>
        <h3>{title}</h3>
        <p>{hint}</p>
        {launchControls}
        {launching && <p className={styles.status} role="status">Создаю сессию…</p>}
        {launchError && <p className={styles.error} role="alert">{launchError}</p>}
      </section>
    );
  }

  return (
    <section className={styles.session} aria-label={`${title}: сессия`}>
      <div className={styles.sessionBar}>
        <span>Сессия {session.session_id.slice(0, 8)}</span>
        <code>{session.session_id}</code>
        <span className={styles.version}>версия {session.state_version}</span>
      </div>
      <SchemaRenderer
        schema={session.ui_schema}
        onAction={handleAction}
        onInspect={handleSchemaInspection}
      />
      <div className={styles.handoffBar}>
        <button type="button" className={styles.primary} onClick={handoff} disabled={handingOff}>
          {handingOff ? 'Возвращаю итог…' : 'Вернуть итог в чат'}
        </button>
        {handoffError && <p className={styles.error} role="alert">{handoffError}</p>}
      </div>
    </section>
  );
}
