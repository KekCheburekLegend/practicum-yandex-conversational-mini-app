/**
 * Общие хелперы для совместной работы с ИИ.
 *
 * Оболочка входит в один и тот же backend API сотрудничества
 * (`POST /api/v1/agents/collaborate`) из двух мест:
 *
 * - свободный композер чата спрашивает планировщика «что мне сделать?» и
 *   предлагает операции, которые пользователь применит вручную;
 * - запрос из чата, привязанный к приложению, нацелен на сессию, которую
 *   пользователь сейчас видит.
 *
 * Оба места показывают один отчёт, поэтому форматирование и преобразование
 * операций живут здесь, а не внутри трёх mini-app.
 */

import { ApiError, collaborateWithAgent } from '../api';
import type { AppId } from '../api/types';

/** Response body of `POST /api/v1/agents/collaborate`. */
export type CollaborateResult = Awaited<ReturnType<typeof collaborateWithAgent>>;

/** Как завершилось ожидающее подтверждение (или почему стало неактуальным). */
export type ConfirmationOutcome = 'approve' | 'reject' | 'stale';

export const CONFIRMATION_REJECTED_ERROR = 'Отклонено пользователем';
export const CONFIRMATION_STALE_ERROR =
  'Операция устарела: состояние сессии изменилось после запроса.';
export const CONFIRMATION_ALREADY_DECIDED_ERROR =
  'Операция уже обработана или отклонена.';

/**
 * Применяет решение к отчёту агента в памяти.
 *
 * Повторяет confirmation gate бэкенда: одобренная операция переходит в
 * `applied_operations`, отклонённая — в `rejected_operations`. Если одобрение
 * сдвинуло версию состояния, остальные ожидающие подтверждения из того же
 * пакета остаются доступными на новой версии.
 */
export function settlePendingConfirmation(
  result: CollaborateResult,
  confirmationId: string,
  outcome: ConfirmationOutcome,
  stateVersion: number,
): CollaborateResult {
  const target = result.pending_confirmations.find(
    (item) => item.confirmation_id === confirmationId,
  );
  if (!target) {
    return { ...result, state_version: stateVersion };
  }

  const versionAdvanced = stateVersion !== result.state_version;
  const rest = result.pending_confirmations.filter(
    (item) => item.confirmation_id !== confirmationId,
  );
  const entry = (item: typeof target, error?: string) => ({
    operation: item.operation,
    ...(item.rationale ? { rationale: item.rationale } : {}),
    ...(error ? { error } : {}),
  });
  const stale = (item: typeof target) => entry(item, CONFIRMATION_STALE_ERROR);

  if (outcome === 'reject') {
    return {
      ...result,
      state_version: stateVersion,
      pending_confirmations: versionAdvanced ? [] : rest,
      rejected_operations: [
        ...result.rejected_operations,
        entry(target, CONFIRMATION_REJECTED_ERROR),
        ...(versionAdvanced ? rest.map(stale) : []),
      ],
    };
  }

  if (outcome === 'stale') {
    return {
      ...result,
      state_version: stateVersion,
      pending_confirmations: versionAdvanced ? [] : rest,
      rejected_operations: [
        ...result.rejected_operations,
        ...(versionAdvanced ? rest.map(stale) : []),
        entry(
          target,
          versionAdvanced
            ? CONFIRMATION_STALE_ERROR
            : CONFIRMATION_ALREADY_DECIDED_ERROR,
        ),
      ],
    };
  }

  // Одобрено. Если версия сессии изменилась, бэкенд переносит остальные
  // ожидающие подтверждения пакета на новую версию, поэтому они остаются
  // в списке и могут быть подтверждены следующими.
  return {
    ...result,
    state_version: stateVersion,
    applied_operations: [...result.applied_operations, entry(target)],
    pending_confirmations: versionAdvanced
      ? rest.map((item) => ({ ...item, expected_version: stateVersion }))
      : rest,
    rejected_operations: result.rejected_operations,
  };
}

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
      'критических операций. Подтвердите или отклоните их в карточке чата.',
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
