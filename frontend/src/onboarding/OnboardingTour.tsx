import { useEffect, useRef, useState } from 'react';
import styles from './onboarding.module.css';
import { StudioIcon } from '../StudioIcon';
import type { AppId } from '../api/types';

export interface TourScenario {
  appId: AppId;
  title: string;
  blurb: string;
  prompt: string;
}

const STORAGE_KEY = 'studio:onboarding:v1';

/** True only when the tour has never been completed or dismissed. */
export function shouldShowOnboarding(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === null;
  } catch {
    // Private mode / disabled storage: do not nag on every load.
    return false;
  }
}

export function markOnboardingSeen(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, 'done');
  } catch {
    // Ignore: the tour simply reappears next time.
  }
}

const STEPS = [
  {
    id: 'welcome',
    eyebrow: 'Шаг 1 из 3',
    title: 'Диалог слева, канвас справа',
    body: 'Опишите задачу обычным языком — Studio подберёт mini-app и соберёт интерфейс сам. Список диалогов сворачивается кнопкой в левой панели.',
  },
  {
    id: 'scenario',
    eyebrow: 'Шаг 2 из 3',
    title: 'Начните с готового сценария',
    body: 'Три частых сценария уже настроены. «Заполнить запрос» подставит текст в поле ввода, «Открыть» сразу переключит канвас.',
  },
  {
    id: 'inspect',
    eyebrow: 'Шаг 3 из 3',
    title: 'Посмотрите, как это устроено',
    body: 'Inspector показывает маршрут, схему и журнал версий — его можно откатить. А во вкладке «Возможности» видно, что уже работает, а что пока нет.',
  },
] as const;

/**
 * First-run tour. Shows once per browser (tracked in localStorage) and can be
 * replayed from the settings modal. Escape closes it; Tab is trapped inside.
 */
export function OnboardingTour({
  open,
  scenarios,
  onSelectScenario,
  onOpenInspector,
  onClose,
}: {
  open: boolean;
  scenarios: TourScenario[];
  onSelectScenario: (scenario: TourScenario) => void;
  onOpenInspector: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  // Reset to the first step every time the tour is opened.
  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  // Focus management: move in on open, return to the trigger on close.
  useEffect(() => {
    if (!open) return;
    restoreFocus.current = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>('button')?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      restoreFocus.current?.focus?.();
    };
  }, [open]);

  // Tab is trapped so focus cannot leave the dialog. Escape is handled by the
  // app-level shortcut listener (tour takes priority over drawers/modal).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const current = STEPS[step];
  const last = step === STEPS.length - 1;

  function finish() {
    markOnboardingSeen();
    onClose();
  }

  return (
    <div className={styles.scrim}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-body"
        ref={dialogRef}
      >
        <div className={styles.head}>
          <span className={styles.brand}>
            <StudioIcon name="studio" />
            Conversational Mini-App Studio
          </span>
          <span className={styles.step} aria-live="polite">{current.eyebrow}</span>
        </div>

        <h2 id="onboarding-title" className={styles.title}>{current.title}</h2>
        <p id="onboarding-body" className={styles.body}>{current.body}</p>

        {current.id === 'scenario' && (
          <ul className={styles.scenarios}>
            {scenarios.map((scenario) => (
              <li key={scenario.appId}>
                <button
                  type="button"
                  className={styles.scenario}
                  onClick={() => {
                    finish();
                    onSelectScenario(scenario);
                  }}
                >
                  <span className={styles.scenarioIcon}><StudioIcon name={scenario.appId} /></span>
                  <span className={styles.scenarioText}>
                    <strong>{scenario.title}</strong>
                    <span>{scenario.blurb}</span>
                  </span>
                  <span className={styles.scenarioGo}>Начать</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {current.id === 'inspect' && (
          <button
            type="button"
            className={styles.inspectDemo}
            onClick={() => {
              finish();
              onOpenInspector();
            }}
          >
            <StudioIcon name="sparkle" />
            Открыть Inspector
          </button>
        )}

        <div className={styles.dots} aria-hidden="true">
          {STEPS.map((item, index) => (
            <span key={item.id} data-active={index === step ? 'true' : undefined} />
          ))}
        </div>

        <div className={styles.actions}>
          <button type="button" className={styles.skip} onClick={finish}>Пропустить</button>
          <div className={styles.nav}>
            {step > 0 && (
              <button type="button" className={styles.secondary} onClick={() => setStep(step - 1)}>
                Назад
              </button>
            )}
            {last ? (
              <button type="button" className={styles.primary} onClick={finish}>
                Понятно, начать
              </button>
            ) : (
              <button type="button" className={styles.primary} onClick={() => setStep(step + 1)}>
                Далее
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
