import { useState } from 'react';
import { createProjectPlannerSession } from '../../api';
import type { ProjectPlannerSession } from '../../api/types';
import type { UIAction } from '../../renderer/SchemaRenderer';
import styles from '../apps.module.css';
import { MiniAppScaffold } from '../MiniAppScaffold';
import {
  describeError,
  toMiniAppSession,
  type MiniAppProps,
} from '../types';

const FIXTURES = ['web-release', 'sprint-clean'] as const;

export function ProjectPlannerApp(props: MiniAppProps) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  async function launch(fixture: (typeof FIXTURES)[number]) {
    setLaunching(true);
    setLaunchError(null);
    try {
      const view: ProjectPlannerSession = await createProjectPlannerSession({
        conversation_id: props.conversationId,
        input: { kind: 'fixture', fixture },
      });
      props.onSessionChange(
        toMiniAppSession('project-planner', view, props.conversationId),
      );
    } catch (error) {
      setLaunchError(describeError(error));
    } finally {
      setLaunching(false);
    }
  }

  function handleAction(action: UIAction) {
    // TODO(project-planner): map schema actions to PlannerOperation and call
    // projectPlannerAction / confirmProjectPlanner with expected_version.
    void action;
  }

  return (
    <MiniAppScaffold
      appId="project-planner"
      title="Открыть Project Planner"
      hint="Запустите фикстуру плана, чтобы получить задачи, сроки и зависимости."
      session={props.session}
      launching={launching}
      launchError={launchError}
      onHandoff={props.onHandoff}
      onInspect={props.onInspect}
      onAction={handleAction}
      launchControls={
        <div className={styles.controls}>
          {FIXTURES.map((fixture) => (
            <button
              key={fixture}
              type="button"
              disabled={launching}
              onClick={() => void launch(fixture)}
            >
              Фикстура {fixture}
            </button>
          ))}
        </div>
      }
    />
  );
}
