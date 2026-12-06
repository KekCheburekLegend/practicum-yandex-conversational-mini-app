import { useState } from 'react';
import { createResearchBoardSession } from '../../api';
import type { ResearchBoardSession } from '../../api/types';
import type { UIAction } from '../../renderer/SchemaRenderer';
import styles from '../apps.module.css';
import { MiniAppScaffold } from '../MiniAppScaffold';
import {
  describeError,
  toMiniAppSession,
  type MiniAppProps,
} from '../types';

const FIXTURE = 'urban-trees' as const;

export function ResearchBoardApp(props: MiniAppProps) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  async function launch() {
    setLaunching(true);
    setLaunchError(null);
    try {
      const view: ResearchBoardSession = await createResearchBoardSession({
        conversation_id: props.conversationId,
        input: { kind: 'fixture', fixture: FIXTURE },
      });
      props.onSessionChange(
        toMiniAppSession('research-board', view, props.conversationId),
      );
    } catch (error) {
      setLaunchError(describeError(error));
    } finally {
      setLaunching(false);
    }
  }

  function handleAction(action: UIAction) {
    // TODO(research-board): map schema actions to ResearchBoardOperation and
    // call researchBoardAction / confirmResearchBoard with expected_version.
    void action;
  }

  return (
    <MiniAppScaffold
      appId="research-board"
      title="Открыть Research Board"
      hint="Запустите фикстуру urban-trees с утверждениями, источниками и доказательствами."
      session={props.session}
      launching={launching}
      launchError={launchError}
      onHandoff={props.onHandoff}
      onInspect={props.onInspect}
      onAction={handleAction}
      launchControls={
        <div className={styles.controls}>
          <button type="button" disabled={launching} onClick={() => void launch()}>
            Фикстура {FIXTURE}
          </button>
        </div>
      }
    />
  );
}
