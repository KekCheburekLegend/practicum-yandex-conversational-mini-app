import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  findConflictsForTask,
  type PlannerAssessment,
  type PlannerDependency,
  type PlannerPlan,
  type ScheduledTask,
} from '../../engines/projectPlanner';
import { canvasScaleOf, usePointerDrag } from '../usePointerDrag';
import { placeTask, placementNotice } from './canvasEdit';
import { daysFromPixels, previewSpan, type TimelineDragMode } from './timelineDrag';
import styles from './planner-canvas.module.css';

type TaskPatch = { duration_days?: number; x?: number; y?: number };

type Props = {
  plan: PlannerPlan;
  assessment: PlannerAssessment;
  mode: 'timeline' | 'graph';
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  /** Persist an edited task through the regular operation pipeline. */
  onEditTask?: (taskId: string, patch: TaskPatch) => void;
  /** Persist a dependency change (relation/lag) through the same pipeline. */
  onEditLink?: (dependency: PlannerDependency) => void;
  /** Apply several dependency changes as one queued batch. */
  onBatchEdit?: (plan: PlannerPlan, links: readonly PlannerDependency[]) => void;
  /** Explain the effect of a canvas gesture in the app's status line. */
  onNotice?: (message: string) => void;
  /** Open the task in the edit form (double click / Enter). */
  onOpenTask?: (taskId: string) => void;
  /** Disabled while another operation is in flight. */
  disabled?: boolean;
  /** Open the matching form in the panel ("add" for a new task, else a link/task id). */
  onFocusForm?: (target: 'add' | string) => void;
  /** Deadline form, shown under the header stat it belongs to. */
  deadlineForm?: ReactNode;
  /** Selected task form, shown under the selection strip. */
  taskForm?: ReactNode;
  taskPanelOpen?: boolean;
  /** Link forms hosted by the canvas: add, edit (picked via an edge or a list). */
  linkPanel?: {
    panel: 'add' | 'edit' | 'remove';
    node: ReactNode;
    /** The link whose editor is open, highlighted in the graph. */
    focusedLinkId: string | null;
  };
  onLinkPanel?: (panel: 'add' | 'edit' | 'remove', linkId: string | null) => void;
  /** Shown when a link form is open in the timeline view, which has no graph to host it. */
  fallbackPanel?: ReactNode;
};

const GRAPH_X_SNAP = 18;
const GRAPH_Y_SNAP = 31;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function tickStep(total: number): number {
  if (total <= 10) return 1;
  if (total <= 30) return 2;
  if (total <= 60) return 5;
  if (total <= 140) return 10;
  return 20;
}

function TaskBadges({ task }: { task: ScheduledTask }) {
  return (
    <span className={styles.badges}>
      {task.is_critical && <span className={styles.badge} data-tone="accent">critical</span>}
      {task.has_conflict && <span className={styles.badge} data-tone="danger">conflict</span>}
      {task.slack_days > 0 && (
        <span className={styles.badge} data-tone="muted">slack {task.slack_days}</span>
      )}
    </span>
  );
}

/** Keyboard equivalent of the pointer gestures on every canvas object. */
function editKeys(onOpen: (() => void) | undefined, onArrow: (direction: 1 | -1) => void) {
  return (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen?.();
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      onArrow(event.key === 'ArrowRight' ? 1 : -1);
    }
  };
}

function Timeline({
  plan,
  assessment,
  selectedTaskId,
  onSelectTask,
  onEditTask,
  onBatchEdit,
  onOpenTask,
  onNotice,
  onFocusForm,
  deadlineForm,
  taskForm,
  taskPanelOpen,
  linkPanel,
  onLinkPanel,
  disabled,
}: Omit<Props, 'mode'>) {
  const tasks = assessment.scheduled;
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const predecessors = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const dependency of plan.dependencies) {
      result.set(dependency.to_task_id, [
        ...(result.get(dependency.to_task_id) ?? []),
        dependency.from_task_id,
      ]);
    }
    return result;
  }, [plan.dependencies]);

  const totalDays = Math.max(
    assessment.total_duration_days,
    plan.target_deadline_day ?? 0,
    ...tasks.map((task) => task.end_day),
    1,
  );
  const step = tickStep(totalDays);
  const ticks: number[] = [];
  for (let day = 0; day <= totalDays; day += step) ticks.push(day);
  if (ticks.at(-1) !== totalDays) ticks.push(totalDays);

  const deadline = plan.target_deadline_day ?? null;
  const deadlineLate = deadline !== null && assessment.total_duration_days > deadline;
  /** Link highlighted while its editor is open (clicked edge or list item). */
  const focusLink = linkPanel?.focusedLinkId ?? null;

  const selected = selectedTaskId ? taskById.get(selectedTaskId) : undefined;
  const selectedConflicts = selectedTaskId
    ? findConflictsForTask(assessment, selectedTaskId)
    : [];
  /** Bar being carried with native drag (a cross-row "place after" gesture). */
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);

  /**
   * Drops `taskId` on `startDay` by re-linking it (see `canvasEdit.placeTask`):
   * every changed link is persisted through the app's operation pipeline and
   * the server recomputes the schedule exactly like this preview did.
   */
  function placeOnDay(taskId: string, startDay: number) {
    const target = taskById.get(taskId);
    if (!target) return;
    setDragTaskId(null);
    const placement = placeTask(plan, taskId, startDay);
    if (!placement.ok) {
      onNotice?.(placementNotice(plan, taskId, placement, startDay));
      return;
    }
    if (placement.links.length === 0) {
      onNotice?.(placementNotice(plan, taskId, placement, startDay));
      return;
    }
    // The parent persists every replaced link together; its own notice reports
    // the saved start day, so a stale "nothing changed" message never wins.
    onBatchEdit?.(plan, placement.links);
  }

  function resizeTask(id: string, direction: 1 | -1) {
    const task = taskById.get(id);
    if (!task) return;
    const duration = clamp(task.duration_days + direction, 1, 365);
    onEditTask?.(id, { duration_days: duration });
    onNotice?.(`Длительность ${id}: ${task.duration_days} → ${duration} дн.`);
  }

  function moveTask(id: string, direction: 1 | -1) {
    const task = taskById.get(id);
    if (!task) return;
    placeOnDay(id, task.start_day + direction);
  }

  useEffect(() => {
    // In-app drags (not pointer gestures) should snap even though the runtime
    // does not know we are looking for new positions.
    if (!dragTaskId) return undefined;
    function clear() {
      setDragTaskId(null);
    }
    window.addEventListener('dragend', clear);
    window.addEventListener('pointerdown', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('pointerdown', clear);
    };
  }, [dragTaskId]);

  return (
    <section className={styles.canvas} aria-label="Диаграмма Ганта">
      <header className={styles.canvasHeader}>
        <div>
          <span className={styles.eyebrow}>Project Planner</span>
          <h2>{plan.title}</h2>
        </div>
        <div className={styles.headerTools}>
          <dl className={styles.headerStats}>
            <div><dt>Длительность</dt><dd>{assessment.total_duration_days} дн.</dd></div>
            <div><dt>Задач</dt><dd>{tasks.length}</dd></div>
            <div>
              <dt>Дедлайн</dt>
              <dd data-tone={deadlineLate ? 'danger' : undefined}>
                <button
                  type="button"
                  className={styles.headerStatButton}
                  aria-expanded={Boolean(deadlineForm)}
                  title="Задать или изменить целевой дедлайн"
                  disabled={disabled}
                  onClick={() => onFocusForm?.('deadline')}
                >
                  {deadline !== null ? `день ${deadline}` : 'задать'}
                </button>
              </dd>
            </div>
          </dl>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.headerAction}
              onClick={() => onFocusForm?.('add')}
              title="Добавить задачу (откроется форма)"
              disabled={disabled}
            >
              + Задача
            </button>
            <button
              type="button"
              className={styles.headerAction}
              onClick={() => onLinkPanel?.('add', null)}
              title="Связать две задачи"
              disabled={disabled || plan.tasks.length < 2}
            >
              + Связь
            </button>
            {plan.dependencies.length > 0 && (
              <button
                type="button"
                className={styles.headerAction}
                onClick={() => onLinkPanel?.('remove', focusLink)}
                title="Удалить зависимость"
                disabled={disabled}
              >
                − Связь
              </button>
            )}
          </div>
        </div>
      </header>

      {deadlineForm && (
        <div className={styles.inlinePanel} data-panel="deadline">
          {deadlineForm}
        </div>
      )}

      <p className={styles.editHint} title="Тяните полосу, чтобы сменить дату (связь пересчитается). Правый край меняет длительность.">
        Потяните полосу · правый край — длительность · Shift + ←/→ — сдвиг
      </p>

      {linkPanel && (
        <div className={styles.inlinePanel} data-panel={`link-${linkPanel.panel}`}>
          {linkPanel.node}
        </div>
      )}

      {selected && (
        <div className={styles.selection} role="status">
          <span className={styles.selectionId}>{selected.id}</span>
          <strong>{selected.title}</strong>
          <span className={styles.selectionMeta}>
            {selected.assignee} · {selected.start_day}–{selected.end_day} дн. · резерв{' '}
            {selected.slack_days}
          </span>
          {selectedConflicts.length > 0 && (
            <span className={styles.selectionConflicts} title={selectedConflicts.map((c) => c.message).join('\n')}>
              {[...new Set(selectedConflicts.map((conflict) => conflict.type))].join(' · ')}
            </span>
          )}
          {taskPanelOpen && <span className={styles.selectionMeta}>Форма задачи открыта</span>}
          <span className={styles.selectionTools}>
            <button
              type="button"
              className={styles.selectionStep}
              title="На день раньше (сдвиг через связь)"
              aria-label={`Сдвинуть задачу ${selected.id} на день раньше`}
              disabled={disabled || selected.start_day === 0}
              onClick={() => moveTask(selected.id, -1)}
            >
              ‹
            </button>
            <span className={styles.selectionDay}>день {selected.start_day}</span>
            <button
              type="button"
              className={styles.selectionStep}
              title="На день позже (сдвиг через связь)"
              aria-label={`Сдвинуть задачу ${selected.id} на день позже`}
              disabled={disabled}
              onClick={() => moveTask(selected.id, 1)}
            >
              ›
            </button>
          </span>
          <button
            type="button"
            className={styles.editButton}
            aria-expanded={taskPanelOpen}
            disabled={disabled}
            title={taskPanelOpen ? 'Скрыть форму задачи' : 'Изменить выбранную задачу'}
            onClick={() => onFocusForm?.('task')}
          >
            Изменить
          </button>
        </div>
      )}

      {taskForm && taskPanelOpen && (
        <div className={styles.inlinePanel} data-panel="task">
          {taskForm}
        </div>
      )}

      <div className={styles.timelineFrame}>
        <div className={styles.timelineInner} style={{ '--days': totalDays } as CSSProperties}>
          <div className={styles.timelineHead}>
            <div className={styles.timelineLabelHead}>Задача</div>
            <div className={styles.timelineTicks}>
              {ticks.map((day) => (
                <span
                  key={day}
                  style={{
                    left: `${(day / totalDays) * 100}%`,
                    transform: day === totalDays ? 'translateX(-100%)' : undefined,
                  }}
                >
                  {`День ${day}`}
                </span>
              ))}
              {deadline !== null && (
                <span
                  className={styles.deadlineLabel}
                  style={{
                    left: `${(deadline / totalDays) * 100}%`,
                    transform: deadline / totalDays > 0.8 ? 'translateX(-100%)' : undefined,
                  }}
                >
                  дедлайн: день {deadline}
                </span>
              )}
            </div>
          </div>

          <div className={styles.timelineBody}>
            {tasks.map((task) => {
              const conflicts = findConflictsForTask(assessment, task.id);
              return (
                <div
                  key={task.id}
                  className={styles.timelineRow}
                  data-selected={task.id === selectedTaskId ? 'true' : 'false'}
                  data-critical={task.is_critical ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className={styles.timelineLabel}
                    onClick={() => onSelectTask(task.id)}
                    onDoubleClick={() => onOpenTask?.(task.id)}
                    title={`${task.id} — ${task.title}`}
                  >
                    <span className={styles.timelineId}>{task.id}</span>
                    <span className={styles.timelineTitleBlock}>
                      <span className={styles.timelineTitle}>{task.title}</span>
                      {(predecessors.get(task.id) ?? []).length > 0 && (
                        <span className={styles.timelineDependency}>
                          после: {(predecessors.get(task.id) ?? []).join(', ')}
                        </span>
                      )}
                    </span>
                  </button>
                  <div
                    className={styles.timelineTrack}
                    style={{ '--step': `${(step / totalDays) * 100}%` } as CSSProperties}
                  >
                    {deadline !== null && (
                      <span
                        className={styles.deadlineLine}
                        data-late={deadlineLate ? 'true' : 'false'}
                        style={{ left: `${(deadline / totalDays) * 100}%` }}
                        aria-hidden="true"
                      />
                    )}
                    <TimelineBar
                      task={task}
                      conflicts={conflicts.map((conflict) => conflict.message)}
                      totalDays={totalDays}
                      selected={task.id === selectedTaskId}
                      disabled={disabled}
                      pinned={plan.dependencies.every((dep) => dep.to_task_id !== task.id)}
                      dragging={dragTaskId === task.id}
                      onDragStart={() => setDragTaskId(task.id)}
                      onPlaceLink={(carriedId) => placeOnDay(carriedId, task.start_day)}
                      onSelect={onSelectTask}
                      onOpen={onOpenTask}
                      onResize={(days) => {
                        if (days === task.duration_days) return;
                        onEditTask?.(task.id, { duration_days: days });
                        onNotice?.(
                          `Длительность ${task.id}: ${task.duration_days} → ${days} дн., `
                          + 'зависимые задачи пересчитаны.',
                        );
                      }}
                      onPlace={(startDay) => placeOnDay(task.id, startDay)}
                      onArrowResize={(direction) => resizeTask(task.id, direction)}
                      onArrowMove={(direction) => moveTask(task.id, direction)}
                    />
                  </div>
                </div>
              );
            })}
            {tasks.length === 0 && (
              <p className={styles.empty}>
                По выбранному фильтру задач нет.{' '}
                <button type="button" className={styles.emptyAction} onClick={() => onFocusForm?.('add')}>
                  Добавить задачу
                </button>
              </p>
            )}
          </div>
        </div>
      </div>

      <footer className={styles.timelineFooter}>
        <div className={styles.legend}>
          <span><i data-tone="default" /> задача</span>
          <span><i data-tone="accent" /> критический путь</span>
          <span><i data-tone="danger" /> конфликт</span>
        </div>
        <p className={styles.criticalPath}>
          <span>Критический путь</span>
          {assessment.critical_path.length > 0
            ? assessment.critical_path.join(' → ')
            : 'не рассчитан (возможен цикл)'}
        </p>
      </footer>

      {linkPanel && (
        <div className={styles.inlinePanel} data-panel={`link-${linkPanel.panel}`}>
          {linkPanel.node}
        </div>
      )}
    </section>
  );
}

/**
 * One Gantt bar. Dragging the bar body places the task on the dropped day
 * (re-linking it), dragging its right edge stretches the duration; a click
 * selects, a double click opens the task. Its date is edited by dragging or
 * with Shift + ←/→; no extra controls float above the bar.
 */
function TimelineBar({
  task,
  conflicts,
  totalDays,
  selected,
  disabled,
  pinned,
  dragging,
  onDragStart,
  onPlaceLink,
  onSelect,
  onOpen,
  onResize,
  onPlace,
  onArrowResize,
  onArrowMove,
}: {
  task: ScheduledTask;
  conflicts: string[];
  totalDays: number;
  selected: boolean;
  disabled?: boolean;
  /** No predecessor link to move along: the start day cannot be dragged. */
  pinned: boolean;
  /** Another row carries this bar in a native drag. */
  dragging: boolean;
  onDragStart: () => void;
  /** A bar was dropped onto this one: start `carriedId` on this row's day. */
  onPlaceLink: (carriedId: string) => void;
  onSelect: (taskId: string) => void;
  onOpen?: (taskId: string) => void;
  onResize: (days: number) => void;
  /** Drop the bar on this start day, re-linking predecessors as needed. */
  onPlace: (startDay: number) => void;
  onArrowResize: (direction: 1 | -1) => void;
  onArrowMove: (direction: 1 | -1) => void;
}) {
  const [preview, setPreview] = useState<{ start: number; duration: number } | null>(null);
  const [drop, setDrop] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<TimelineDragMode>('move');
  const previewRef = useRef<{ start: number; duration: number } | null>(null);

  function dayDelta(dx: number): number {
    // The drag delta and the track rect are both viewport pixels, so the ratio
    // stays correct at any canvas zoom.
    return daysFromPixels(dx, trackRef.current?.getBoundingClientRect().width ?? 0, totalDays);
  }

  /**
   * Start day the bar was released on. Read from the live preview when there is
   * one: pointer capture can retarget `pointerup` to a child of the press
   * target, and then its coordinates are the last move, not the drop point.
   */
  function releasedStart(finalDx: number, dragged: boolean): number {
    if (previewRef.current) return previewRef.current.start;
    return Math.max(0, task.start_day + (dragged ? dayDelta(finalDx) : 0));
  }

  function update(next: { start: number; end: number }) {
    const span = { start: next.start, duration: Math.max(1, next.end - next.start) };
    previewRef.current = span;
    setPreview(span);
  }

  const drag = usePointerDrag({
    onStart: (event) => {
      // The edge handle wins over anything else under the press.
      const target = event.target as HTMLElement;
      modeRef.current =
        target.closest('[data-edge="true"]') !== null ? 'resize' : 'move';
      update(previewSpan(task, modeRef.current, 0));
    },
    onMove: ({ dx }) => update(previewSpan(task, modeRef.current, dayDelta(dx))),
    onEnd: (final, dragged) => {
      const released = releasedStart(final.dx, dragged);
      const releasedDuration = previewRef.current?.duration ?? task.duration_days;
      previewRef.current = null;
      setPreview(null);
      setDrop(false);
      if (!dragged) return;
      if (modeRef.current === 'resize') {
        onResize(releasedDuration);
        return;
      }
      onPlace(released);
    },
  });

  const duration = preview?.duration ?? task.duration_days;
  const start = preview?.start ?? task.start_day;
  const end = start + duration;
  const left = (start / totalDays) * 100;
  const width = Math.max((1 / totalDays) * 100, (duration / totalDays) * 100);
  const changed = preview !== null && (start !== task.start_day || duration !== task.duration_days);

  return (
    <div
      ref={trackRef}
      className={styles.trackSurface}
      data-drop={drop ? 'true' : undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('text/plain')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'link';
        setDrop(true);
      }}
      onDragLeave={() => setDrop(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDrop(false);
        const carrier = event.dataTransfer.getData('text/plain');
        if (carrier && carrier !== task.id) {
          // Row-to-row drag: dropping onto this bar starts the carried task on
          // the same day, re-linking it to this row's predecessor chain.
          onPlaceLink(carrier);
          return;
        }        if (/^-?\d+$/.test(carrier)) onPlace(Math.max(0, Number(carrier)));
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={`${task.id} · ${task.title}. ${start}–${end} дн., длительность ${duration} дн. Enter — открыть, ←/→ — длительность, Shift + ←/→ — сдвиг.`}
        className={styles.bar}
        data-tone={conflicts.length > 0 ? 'danger' : task.is_critical ? 'accent' : 'default'}
        data-selected={selected ? 'true' : 'false'}
        data-disabled={disabled ? 'true' : undefined}
        data-editing={changed ? 'true' : undefined}
        data-carrying={dragging ? 'true' : undefined}
        data-pinned={pinned ? 'true' : undefined}
        draggable={!disabled}
        onDragStart={(event) => {
          // Native drag carries the task id; dropping it on another row means
          // "put it right after that task". A plain click never triggers it.
          event.dataTransfer.effectAllowed = 'link';
          event.dataTransfer.setData('text/plain', task.id);
          onDragStart();
        }}
        style={{ left: `${left}%`, width: `${width}%` }}
        title={
          conflicts.length > 0
            ? conflicts.join('\n')
            : pinned
              ? `«${task.title}» · ${start}–${end} дн. Нет предшественников — сдвинуть старт можно, только добавив зависимость. `
                + 'Правый край меняет длительность.'
              : `${task.title} · ${start}–${end} дн. Тяните полосу, чтобы сменить дату, правый край — длительность.`
        }
        onClick={() => onSelect(task.id)}
        onDoubleClick={() => onOpen?.(task.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen?.(task.id);
            return;
          }
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
          event.preventDefault();
          const direction = event.key === 'ArrowRight' ? 1 : -1;
          if (event.shiftKey) onArrowMove(direction);
          else onArrowResize(direction);
        }}
        {...drag}
      >
        <span className={styles.barLabel}>
          {conflicts.length > 0 && (
            <span className={styles.barFlag} aria-hidden="true">!</span>
          )}
          <span>{task.id}</span>
          {pinned && !changed && <span className={styles.barPin}>без связи</span>}
          {changed && (
            <span className={styles.barDelta}>
              {start}–{end} дн.
            </span>
          )}
        </span>
        <span
          className={styles.resizeHandle}
          data-edge="true"
          data-no-drag="true"
          title="Потяните, чтобы изменить длительность"
          role="separator"
          aria-orientation="vertical"
          aria-label={`Изменить длительность задачи ${task.id}`}
          aria-valuenow={duration}
          aria-valuemin={1}
          aria-valuemax={365}
          onPointerDown={(event) => {
            event.stopPropagation();
            drag.onPointerDown(event);
          }}
          onPointerMove={(event) => {
            event.stopPropagation();
            drag.onPointerMove(event);
          }}
          onPointerUp={(event) => {
            event.stopPropagation();
            drag.onPointerUp(event);
          }}
          onPointerCancel={(event) => {
            event.stopPropagation();
            drag.onPointerCancel?.(event);
          }}
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    </div>
  );
}

function Graph({
  plan,
  assessment,
  selectedTaskId,
  onSelectTask,
  onEditTask,
  onOpenTask,
  onFocusForm,
  linkPanel,
  onLinkPanel,
  disabled,
}: Omit<Props, 'mode' | 'deadlineForm'>) {
  const layout = useMemo(() => {
    const tasks = assessment.scheduled;
    const ids = new Set(tasks.map((task) => task.id));
    const edges = assessment.edges.filter(
      (edge) => ids.has(edge.from_task_id) && ids.has(edge.to_task_id),
    );

    const levels = new Map(tasks.map((task) => [task.id, 0]));
    for (let pass = 0; pass < Math.min(tasks.length, 24); pass += 1) {
      let moved = false;
      for (const edge of edges) {
        const next = Math.min(
          (levels.get(edge.from_task_id) ?? 0) + 1,
          Math.max(tasks.length - 1, 1),
        );
        if (next > (levels.get(edge.to_task_id) ?? 0)) {
          levels.set(edge.to_task_id, next);
          moved = true;
        }
      }
      if (!moved) break;
    }

    const columns = new Map<number, ScheduledTask[]>();
    for (const task of tasks) {
      const level = levels.get(task.id) ?? 0;
      columns.set(level, [...(columns.get(level) ?? []), task]);
    }
    const positions = new Map<string, { x: number; y: number }>();
    let maxRows = 0;
    let maxLevel = 0;
    for (const [level, column] of columns) {
      maxLevel = Math.max(maxLevel, level);
      maxRows = Math.max(maxRows, column.length);
      column.forEach((task, index) => {
        // A position the user dragged wins over the automatic layout.
        positions.set(
          task.id,
          typeof task.x === 'number' && typeof task.y === 'number'
            ? { x: task.x, y: task.y }
            : { x: 16 + level * 198, y: 18 + index * 62 },
        );
      });
    }

    return {
      tasks,
      edges,
      positions,
        width: Math.max(320, 16 + maxLevel * 198 + 176),
        height: Math.max(180, 18 + maxRows * 62),
    };
  }, [assessment]);

  return (
    <section className={styles.canvas} aria-label="Граф зависимостей">
      <header className={styles.canvasHeader}>
        <div>
          <span className={styles.eyebrow}>Project Planner</span>
          <h2>{plan.title}</h2>
        </div>
        <div className={styles.graphActions}>
          <p className={styles.graphHint}>
            Перетащите задачу · нажмите связь, чтобы изменить её
          </p>
          <button
            type="button"
            className={styles.graphAction}
            onClick={() => onFocusForm?.('add')}
            title="Добавить задачу (откроется форма)"
            disabled={disabled}
          >
            + Задача
          </button>
          <button
            type="button"
            className={styles.graphAction}
            onClick={() => onLinkPanel?.('add', null)}
            title="Связать две задачи"
            disabled={disabled || plan.tasks.length < 2}
          >
            + Связь
          </button>
          {plan.dependencies.length > 0 && (
            <button
              type="button"
              className={styles.graphAction}
              onClick={() => onLinkPanel?.('remove', linkPanel?.focusedLinkId ?? null)}
              title="Удалить зависимость"
              disabled={disabled}
            >
              − Связь
            </button>
          )}
        </div>
      </header>

      {linkPanel && (
        <div className={styles.inlinePanel} data-panel={`link-${linkPanel.panel}`}>
          {linkPanel.node}
        </div>
      )}

      <div className={styles.graphViewport}>
        <div className={styles.graph} style={{ width: layout.width, height: layout.height }}>
          <svg
            className={styles.graphEdges}
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            <defs>
              <marker id="planner-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--border-strong, #353a3d)' }} />
              </marker>
              <marker id="planner-arrow-accent" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--accent, #5e6ad2)' }} />
              </marker>
              <marker id="planner-arrow-danger" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--danger, #f05252)' }} />
              </marker>
            </defs>
            {layout.edges.map((edge) => {
              const from = layout.positions.get(edge.from_task_id);
              const to = layout.positions.get(edge.to_task_id);
              if (!from || !to) return null;
              const x1 = from.x + 164;
              const y1 = from.y + 22;
              const x2 = to.x - 4;
              const y2 = to.y + 22;
              const bend = Math.max(24, Math.abs(x2 - x1) / 2);
              return (
                <g key={edge.id}>
                  <path
                    className={styles.edgeHit}
                    d={`M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                    onClick={() => onLinkPanel?.('edit', edge.id)}
                  >
                    <title>{`${edge.id}: нажмите, чтобы изменить связь`}</title>
                  </path>
                  <path
                    d={`M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                    data-tone={edge.has_conflict ? 'danger' : edge.is_critical ? 'accent' : 'default'}
                    data-focused={linkPanel?.focusedLinkId === edge.id ? 'true' : 'false'}
                    markerEnd={
                      edge.has_conflict
                        ? 'url(#planner-arrow-danger)'
                        : edge.is_critical
                          ? 'url(#planner-arrow-accent)'
                          : 'url(#planner-arrow)'
                    }
                  />
                </g>
              );
            })}
          </svg>

          {layout.tasks.map((task) => {
            const position = layout.positions.get(task.id);
            if (!position) return null;
            return (
              <GraphNode
                key={task.id}
                task={task}
                position={position}
                selected={task.id === selectedTaskId}
                disabled={disabled}
                onSelect={onSelectTask}
                onOpen={onOpenTask}
                onMove={(x, y) => onEditTask?.(task.id, { x, y })}
              />
            );
          })}

          {layout.tasks.length === 0 && (
            <p className={styles.empty}>По выбранному фильтру задач нет.</p>
          )}
        </div>
      </div>

      <footer className={styles.timelineFooter}>
        <div className={styles.legend}>
          <span><i data-tone="default" /> зависимость</span>
          <span><i data-tone="accent" /> критическая</span>
          <span><i data-tone="danger" /> конфликт</span>
        </div>
        <p className={styles.criticalPath}>
          <span>Критический путь</span>
          {assessment.critical_path.length > 0
            ? assessment.critical_path.join(' → ')
            : 'не рассчитан (возможен цикл)'}
        </p>
      </footer>
    </section>
  );
}

/** Movable graph node; the drop position persists on the task as `x`/`y`. */
function GraphNode({
  task,
  position,
  selected,
  disabled,
  onSelect,
  onOpen,
  onMove,
}: {
  task: ScheduledTask;
  position: { x: number; y: number };
  selected: boolean;
  disabled?: boolean;
  onSelect: (taskId: string) => void;
  onOpen?: (taskId: string) => void;
  onMove: (x: number, y: number) => void;
}) {
  const [delta, setDelta] = useState<{ x: number; y: number } | null>(null);
  const nodeRef = useRef<HTMLButtonElement>(null);
  const zoomRef = useRef(1);
  const drag = usePointerDrag({
    onStart: () => {
      zoomRef.current = canvasScaleOf(nodeRef.current);
      setDelta({ x: 0, y: 0 });
    },
    onMove: ({ dx, dy }) =>
      setDelta({ x: dx / zoomRef.current, y: dy / zoomRef.current }),
    onEnd: (final, dragged) => {
      const zoom = zoomRef.current || 1;
      setDelta(null);
      if (!dragged) return;
      onMove(
        Math.max(0, Math.round((position.x + final.dx / zoom) / GRAPH_X_SNAP) * GRAPH_X_SNAP),
        Math.max(0, Math.round((position.y + final.dy / zoom) / GRAPH_Y_SNAP) * GRAPH_Y_SNAP),
      );
    },
  });

  return (
    <button
      ref={nodeRef}
      type="button"
      className={styles.node}
      data-selected={selected ? 'true' : 'false'}
      data-dragging={delta ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      data-tone={task.has_conflict ? 'danger' : task.is_critical ? 'accent' : 'default'}
      style={{ left: position.x + (delta?.x ?? 0), top: position.y + (delta?.y ?? 0) }}
      onClick={() => onSelect(task.id)}
      onDoubleClick={() => onOpen?.(task.id)}
      onKeyDown={editKeys(() => onOpen?.(task.id), () => undefined)}
      title={`${task.title} · ${task.assignee} · перетащите, двойной клик — изменить`}
      {...drag}
    >
      <span className={styles.nodeTop}>
        <span className={styles.nodeId}>{task.id}</span>
        <span className={styles.nodeDays}>
          {delta ? `x${Math.round(position.x + delta.x)} y${Math.round(position.y + delta.y)}` : `${task.duration_days}д`}
        </span>
      </span>
      <span className={styles.nodeTitle}>{task.title}</span>
      <TaskBadges task={task} />
    </button>
  );
}

export function PlannerCanvas(props: Props) {
  return props.mode === 'timeline' ? <Timeline {...props} /> : <Graph {...props} />;
}

