import type { ResearchBoardOperation } from '../../api/types';
import type { Board } from '../../engines/researchBoard';
import type { FormValue, UIAction } from '../../renderer/SchemaRenderer';

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_TEXT = 4000;
const MAX_TITLE = 200;
const MAX_URL = 2000;

export class FormActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormActionError';
  }
}

function text(payload: Record<string, FormValue>, key: string): string {
  const value = payload[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function required(payload: Record<string, FormValue>, key: string, message: string): string {
  const value = text(payload, key);
  if (!value) throw new FormActionError(message);
  return value;
}

function maxLength(value: string, limit: number, message: string): string {
  if (value.length > limit) throw new FormActionError(message);
  return value;
}

function existingIds(board: Board): string[] {
  return [
    ...board.claims.map((item) => item.id),
    ...board.sources.map((item) => item.id),
    ...board.evidence.map((item) => item.id),
    ...board.links.map((item) => item.id),
  ];
}

/**
 * Generates a client-side entity id in the `claim-<timestamp>` form. A numeric
 * suffix keeps ids unique if two entities are created within the same
 * millisecond or if the timestamp happens to clash with an existing id.
 */
export function nextEntityId(
  prefix: string,
  ids: Iterable<string> = [],
  now: number = Date.now(),
): string {
  const used = new Set(ids);
  const base = `${prefix}-${now}`;
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function isHttpUrl(value: string): boolean {
  if (value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function sourceExists(board: Board, sourceId: string): boolean {
  return board.sources.some((source) => source.id === sourceId);
}

function evidenceExists(board: Board, evidenceId: string): boolean {
  return board.evidence.some((item) => item.id === evidenceId);
}

function claimExists(board: Board, claimId: string): boolean {
  return board.claims.some((claim) => claim.id === claimId);
}

/**
 * Maps one Schema Renderer action payload to the API operation understood by
 * `POST /api/research-board/sessions/{id}/actions`. Input problems are reported
 * as `FormActionError` before any network request is made.
 */
export function operationFromAction(
  action: UIAction,
  board: Board,
  now: number = Date.now(),
): ResearchBoardOperation {
  switch (action.action) {
    case 'add_claim': {
      const value = maxLength(
        required(action.payload, 'claim_text', 'Укажите текст утверждения.'),
        MAX_TEXT,
        'Текст утверждения не должен превышать 4000 символов.',
      );
      return {
        action: 'add_claim',
        claim: {
          id: nextEntityId('claim', existingIds(board), now),
          text: value,
        },
      };
    }

    case 'add_source': {
      const title = maxLength(
        required(action.payload, 'source_title', 'Укажите название источника.'),
        MAX_TITLE,
        'Название источника не должно превышать 200 символов.',
      );
      const url = maxLength(
        required(action.payload, 'source_url', 'Укажите URL источника.'),
        MAX_URL,
        'URL источника не должен превышать 2000 символов.',
      );
      if (!isHttpUrl(url)) {
        throw new FormActionError('URL источника должен быть http(s) без логина и пароля.');
      }
      return {
        action: 'add_source',
        source: {
          id: nextEntityId('source', existingIds(board), now),
          title,
          url,
        },
      };
    }

    case 'add_evidence': {
      const sourceId = required(action.payload, 'source_id', 'Выберите источник.');
      if (!sourceExists(board, sourceId)) {
        throw new FormActionError('Выбранный источник отсутствует на доске.');
      }
      const excerpt = maxLength(
        required(action.payload, 'excerpt', 'Укажите фрагмент доказательства.'),
        MAX_TEXT,
        'Фрагмент доказательства не должен превышать 4000 символов.',
      );
      const locator = maxLength(
        text(action.payload, 'locator'),
        MAX_TITLE,
        'Локатор не должен превышать 200 символов.',
      );
      return {
        action: 'add_evidence',
        evidence: {
          id: nextEntityId('evidence', existingIds(board), now),
          source_id: sourceId,
          excerpt,
          locator: locator || null,
        },
      };
    }

    case 'add_link': {
      const fromId = required(
        action.payload,
        'from_id',
        'Выберите начало связи: доказательство или утверждение.',
      );
      if (!IDENTIFIER.test(fromId)) {
        throw new FormActionError('ID начала связи может содержать только латиницу, цифры, _ и -.');
      }
      const reportedType = text(action.payload, 'from_type');
      // The form picks an id; its type is inferred. Callers that still send
      // `from_type` explicitly keep their stricter error messages.
      const fromType = reportedType === 'evidence' || reportedType === 'claim'
        ? reportedType
        : evidenceExists(board, fromId)
          ? 'evidence'
          : claimExists(board, fromId)
            ? 'claim'
            : null;
      if (!fromType) {
        throw new FormActionError('На доске нет доказательства или утверждения с таким ID.');
      }
      const toClaimId = required(action.payload, 'to_claim_id', 'Выберите утверждение-цель.');
      if (!claimExists(board, toClaimId)) {
        throw new FormActionError('Выбранное утверждение-цель отсутствует на доске.');
      }
      if (fromType === 'evidence' && !evidenceExists(board, fromId)) {
        throw new FormActionError('Доказательство с таким ID отсутствует на доске.');
      }
      if (fromType === 'claim' && !claimExists(board, fromId)) {
        throw new FormActionError('Утверждение с таким ID отсутствует на доске.');
      }
      const relation = text(action.payload, 'relation');
      if (relation !== 'supports' && relation !== 'contradicts') {
        throw new FormActionError('Выберите отношение supports или contradicts.');
      }
      if (fromType === 'claim' && relation === 'supports') {
        throw new FormActionError('Связь между утверждениями может быть только противоречием.');
      }
      if (fromType === 'claim' && fromId === toClaimId) {
        throw new FormActionError('Утверждение не может противоречить само себе.');
      }
      const duplicate = board.links.some(
        (link) =>
          link.from_type === fromType &&
          link.from_id === fromId &&
          link.to_claim_id === toClaimId,
      );
      if (duplicate) {
        throw new FormActionError('Такая направленная связь уже существует.');
      }
      return {
        action: 'add_link',
        link: {
          id: nextEntityId('link', existingIds(board), now),
          from_type: fromType,
          from_id: fromId,
          to_claim_id: toClaimId,
          relation,
        },
      };
    }

    case 'update_claim': {
      const claimId = required(action.payload, 'claim_id', 'Выберите утверждение.');
      if (!claimExists(board, claimId)) {
        throw new FormActionError('Выбранное утверждение отсутствует на доске.');
      }
      return updateClaimOperation(
        claimId,
        required(action.payload, 'claim_text', 'Укажите новую формулировку.'),
      );
    }

    case 'set_resolution': {      const linkId = required(action.payload, 'link_id', 'Выберите противоречие.');
      const target = board.links.find(
        (link) => link.id === linkId && link.relation === 'contradicts',
      );
      if (!target) {
        throw new FormActionError('Связь-противоречие с таким ID отсутствует на доске.');
      }
      const note = maxLength(
        required(action.payload, 'note', 'Укажите примечание к решению.'),
        MAX_TEXT,
        'Примечание не должно превышать 4000 символов.',
      );
      return {
        action: 'set_resolution',
        link_id: linkId,
        resolution: { status: 'resolved', note },
      };
    }

    case 'delete_claim': {
      const claimId = required(action.payload, 'claim_id', 'Выберите утверждение.');
      if (!claimExists(board, claimId)) {
        throw new FormActionError('Выбранное утверждение отсутствует на доске.');
      }
      return { action: 'delete_claim', claim_id: claimId };
    }

    case 'bulk_delete_links': {
      const raw = required(action.payload, 'link_ids', 'Укажите ID связей через запятую.');
      const linkIds = raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (linkIds.length < 2) {
        throw new FormActionError('Укажите минимум две связи через запятую.');
      }
      if (new Set(linkIds).size !== linkIds.length) {
        throw new FormActionError('ID связей должны быть уникальными.');
      }
      if (linkIds.some((linkId) => !IDENTIFIER.test(linkId))) {
        throw new FormActionError('ID связей могут содержать только латиницу, цифры, _ и -.');
      }
      return { action: 'bulk_delete_links', link_ids: linkIds };
    }

    case 'export':
      return { action: 'export' };

    default:
      throw new FormActionError(`Неизвестное действие: ${action.action}`);
  }
}

/**
 * In-place claim edit from the board card: the id never changes, only the text.
 */
export function updateClaimOperation(
  claimId: string,
  text: string,
): ResearchBoardOperation {
  const value = maxLength(
    text.trim(),
    MAX_TEXT,
    'Текст утверждения не должен превышать 4000 символов.',
  );
  if (!value) throw new FormActionError('Текст утверждения не может быть пустым.');
  if (!IDENTIFIER.test(claimId)) {
    throw new FormActionError('Некорректный ID утверждения.');
  }
  return { action: 'update_claim', claim: { id: claimId, text: value } };
}

/** Critical operations require a server-side confirmation before execution. */
export function isCriticalOperation(operation: ResearchBoardOperation): boolean {
  return (
    operation.action === 'delete_claim' ||
    operation.action === 'bulk_delete_links' ||
    operation.action === 'export'
  );
}

export function operationLabel(operation: ResearchBoardOperation): string {
  switch (operation.action) {
    case 'add_claim':
      return 'Добавление утверждения';
    case 'update_claim':
      return 'Изменение утверждения';
    case 'add_source':
      return 'Добавление источника';
    case 'add_evidence':
      return 'Добавление доказательства';
    case 'add_link':
      return 'Добавление связи';
    case 'set_resolution':
      return 'Решение по противоречию';
    case 'delete_claim':
      return 'Удаление утверждения';
    case 'bulk_delete_links':
      return 'Массовое удаление связей';
    case 'export':
      return 'Экспорт доски';
    default:
      return 'Действие';
  }
}
