import type {
  Board,
  BoardClaim,
  BoardEvidence,
  BoardFilter,
  BoardLink,
  BoardResolution,
  BoardResolutionEntry,
  BoardSource,
} from '../../engines/researchBoard';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function claimFrom(value: Record<string, unknown>): BoardClaim | null {
  const id = stringValue(value.id);
  const text = stringValue(value.text);
  return id && text ? { id, text } : null;
}

function sourceFrom(value: Record<string, unknown>): BoardSource | null {
  const id = stringValue(value.id);
  const title = stringValue(value.title);
  const url = stringValue(value.url);
  return id && title && url ? { id, title, url } : null;
}

function evidenceFrom(value: Record<string, unknown>): BoardEvidence | null {
  const id = stringValue(value.id);
  const sourceId = stringValue(value.source_id);
  const excerpt = stringValue(value.excerpt);
  if (!id || !sourceId || !excerpt) return null;
  const locator = stringValue(value.locator);
  return { id, source_id: sourceId, excerpt, locator: locator || null };
}

function linkFrom(value: Record<string, unknown>): BoardLink | null {
  const id = stringValue(value.id);
  const fromId = stringValue(value.from_id);
  const toClaimId = stringValue(value.to_claim_id);
  const relation = value.relation;
  if (!id || !fromId || !toClaimId) return null;
  if (relation !== 'supports' && relation !== 'contradicts') return null;
  return {
    id,
    from_type: value.from_type === 'claim' ? 'claim' : 'evidence',
    from_id: fromId,
    to_claim_id: toClaimId,
    relation,
  };
}

function resolutionFrom(value: Record<string, unknown>): BoardResolutionEntry | null {
  const linkId = stringValue(value.link_id);
  const raw = value.resolution;
  if (!linkId || !isRecord(raw)) return null;
  const status = raw.status;
  if (status !== 'open' && status !== 'resolved') return null;
  const note = stringValue(raw.note)?.trim();
  const resolution: BoardResolution = { status, note: note || null };
  return { link_id: linkId, resolution };
}

/**
 * Converts the permissive session payload into the exact shape expected by the
 * client assessment engine. The backend already validates the board; this
 * normalizer keeps the UI safe for cached or hand-edited payloads as well.
 */
export function boardFromPayload(payload: unknown): Board {
  const raw = isRecord(payload) ? payload : {};
  const title = stringValue(raw.title)?.trim();
  return {
    title: title || 'Research Board',
    claims: records(raw.claims).map(claimFrom).filter((item): item is BoardClaim => item !== null),
    sources: records(raw.sources).map(sourceFrom).filter((item): item is BoardSource => item !== null),
    evidence: records(raw.evidence)
      .map(evidenceFrom)
      .filter((item): item is BoardEvidence => item !== null),
    links: records(raw.links).map(linkFrom).filter((item): item is BoardLink => item !== null),
    resolutions: records(raw.resolutions)
      .map(resolutionFrom)
      .filter((item): item is BoardResolutionEntry => item !== null),
  };
}

export const BOARD_FILTERS: readonly BoardFilter[] = [
  'Все',
  'Без подтверждения',
  'С противоречиями',
  'Без источников',
];

export function isBoardFilter(value: unknown): value is BoardFilter {
  return typeof value === 'string' && (BOARD_FILTERS as readonly string[]).includes(value);
}

export function resolutionForLink(board: Board, linkId: string): BoardResolution | undefined {
  return board.resolutions.find((entry) => entry.link_id === linkId)?.resolution;
}
