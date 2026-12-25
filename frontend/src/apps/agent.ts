/**
 * Shared helpers for "work together with AI".
 *
 * The shell exposes two entering points into the same backend cooperation API
 * (`POST /api/v1/agents/collaborate`):
 *
 * - the unbound chat composer, which asks the planner "what should I do?" and
 *   proposes operations for the user to apply by hand;
 * - an app-bound request from the chat drawer, which targets the session the
 *   user is currently looking at.
 *
 * Both render the same report, so the formatting and the operation conversion
 * live here instead of inside three mini-apps.
 */

import { ApiError, collaborateWithAgent } from '../api';
import type { AppId } from '../api/types';

/** Response body of `POST /api/v1/agents/collaborate`. */
export type CollaborateResult = Awaited<ReturnType<typeof collaborateWithAgent>>;

export function isCollaborateResult(value: unknown): value is CollaborateResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.status === 'string' && typeof record.reply_text === 'string';
}

/** Human-readable text for one cooperation report. */
export function describeCollaboration(result: CollaborateResult): string {
  const lines: string[] = [result.reply_text.trim()];
  if (result.applied_operations.length > 0) {
    lines.push(
      `Применено операций: ${result.applied_operations.length}. ` +
      'Изменения сохранены на сервере — проверьте результат на холсте.',
    );
  }
  if (result.pending_confirmations.length > 0) {
    lines.push(
      `Нужно ваше подтверждение: ${result.pending_confirmations.length} ` +
      'критических операций. Откройте их в мини-приложении и решите вручную.',
    );
  }
  if (result.proposed_operations.length > 0) {
    lines.push(
      `Предложения без автоприменения: ${result.proposed_operations.length}.`,
    );
  }
  if (result.rejected_operations.length > 0) {
    const reasons = result.rejected_operations
      .map((item) => item.error)
      .filter((error): error is string => typeof error === 'string' && error.length > 0)
      .slice(0, 3);
    lines.push(
      `Отклонено сервером: ${result.rejected_operations.length}.` +
      (reasons.length > 0 ? ` ${reasons.join('; ')}` : ''),
    );
  }
  for (const warning of result.warnings.slice(0, 3)) lines.push(warning);
  return lines.filter(Boolean).join('\n\n');
}

/** Short status for the collaboration banner. */
export function collaborationStatus(result: CollaborateResult): string {
  switch (result.status) {
    case 'completed':
      return `Агент ${result.agent_id} · версия ${result.state_version}`;
    case 'disabled':
      return 'Совместная работа отключена на сервере';
    case 'no_agent':
      return 'ИИ-агент не подключён';
    default:
      return `Агент ${result.agent_id} · статус ${result.status}`;
  }
}

/**
 * True when the backend answered with its structured "cooperation is off"
 * body instead of applied changes, so the caller can show a setup hint.
 */
export function collaborationDisabled(result: CollaborateResult): boolean {
  return result.status === 'disabled' || result.status === 'no_agent';
}

export function isApiStatus(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}

/** A one-line name for an operation returned by the agent. */
export function operationName(operation: unknown): string {
  if (operation && typeof operation === 'object' && 'action' in operation) {
    const action = (operation as { action?: unknown }).action;
    if (typeof action === 'string') return ACTION_LABELS[action] ?? action;
  }
  return 'операция';
}

const ACTION_LABELS: Record<string, string> = {
  add_task: 'добавлена задача',
  update_task: 'обновлена задача',
  delete_task: 'удалена задача',
  add_dependency: 'добавлена связь',
  remove_dependency: 'удалена связь',
  set_deadline: 'изменён дедлайн',
  bulk_shift_durations: 'массовый сдвиг',
  add_claim: 'добавлено утверждение',
  add_source: 'добавлен источник',
  add_evidence: 'добавлено доказательство',
  add_link: 'добавлена связь',
  set_resolution: 'решено противоречие',
  delete_claim: 'удалено утверждение',
  bulk_delete_links: 'удалены связи',
  set_filter: 'добавлен фильтр',
  set_group_by: 'изменена группировка',
  set_what_if: 'изменён What-If',
  reset_configuration: 'сброшена конфигурация',
  export: 'экспорт',
};

/** Apps whose ops are accepted by the cooperation endpoint. */
export const COLLABORATION_APPS: readonly AppId[] = [
  'project-planner',
  'research-board',
  'data-explorer',
];
