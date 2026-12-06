/**
 * Client-side Research Board assessment helpers.
 *
 * These helpers are a defensive mirror of `backend/research_board/board.py`
 * and are intended for local previews only: they never mutate the board they
 * receive, and they tolerate state that the backend would normally reject
 * (dangling links, duplicate links, missing resolutions).
 */

export type BoardClaim = { id: string; text: string };

export type BoardSource = { id: string; title: string; url: string };

export type BoardEvidence = {
  id: string;
  source_id: string;
  excerpt: string;
  locator?: string | null;
};

export type BoardResolution = {
  status: 'open' | 'resolved';
  note?: string | null;
};

/** A contradiction resolution keyed by link ID, mirroring backend `Contradiction`. */
export type BoardResolutionEntry = {
  link_id: string;
  resolution: BoardResolution;
};

export type BoardLink = {
  id: string;
  from_type: 'evidence' | 'claim';
  from_id: string;
  to_claim_id: string;
  relation: 'supports' | 'contradicts';
};

export type Board = {
  title: string;
  claims: BoardClaim[];
  sources: BoardSource[];
  evidence: BoardEvidence[];
  links: BoardLink[];
  resolutions: BoardResolutionEntry[];
};

export type ClaimStatus = 'supported' | 'unsupported' | 'disputed';

export type ClaimAssessment = {
  claim: BoardClaim;
  status: ClaimStatus;
  support_ids: string[];
  contradiction_ids: string[];
  unresolved_ids: string[];
  evidence_links: BoardLink[];
  contradictions: BoardLink[];
};

export type BoardAssessment = {
  claims: ClaimAssessment[];
  confirmed_claims: BoardClaim[];
  unsourced_claims: BoardClaim[];
  unsupported_claims: BoardClaim[];
  unresolved_contradictions: BoardLink[];
  open_contradiction_count: number;
};

export type BoardFilter =
  | 'Все'
  | 'Без подтверждения'
  | 'С противоречиями'
  | 'Без источников';

export type BoardSummary = {
  claims: number;
  sources: number;
  evidence: number;
  unsourced: number;
  contradictions: number;
  confirmed: number;
};

export type HandoffPreview = {
  confirmed: string[];
  unsourced: string[];
  contradictions: string[];
};

function fromTypeOf(link: BoardLink): 'evidence' | 'claim' {
  // The backend defaults `from_type` to "evidence"; tolerate raw fixture data
  // that omits it even though the frontend type requires it.
  return link.from_type === 'claim' ? 'claim' : 'evidence';
}

function isOpen(
  link: BoardLink,
  resolutions: Map<string, BoardResolution>,
): boolean {
  return resolutions.get(link.id)?.status !== 'resolved';
}

function directionKey(link: BoardLink): string {
  return `${fromTypeOf(link)}\u0000${link.from_id}\u0000${link.to_claim_id}`;
}

/**
 * Returns links that can participate in an assessment. Links with an unknown
 * endpoint, invalid claim-to-claim directions and duplicate links are ignored
 * instead of rejecting the whole board.
 */
function validLinks(board: Board): BoardLink[] {
  const claimIds = new Set(board.claims.map((claim) => claim.id));
  const evidenceIds = new Set(board.evidence.map((item) => item.id));
  const seenIds = new Set<string>();
  const seenDirections = new Set<string>();
  const result: BoardLink[] = [];

  for (const link of board.links) {
    if (!link || !link.id || seenIds.has(link.id)) continue;
    if (link.relation !== 'supports' && link.relation !== 'contradicts') continue;

    const fromType = fromTypeOf(link);
    const fromIds = fromType === 'evidence' ? evidenceIds : claimIds;
    if (!fromIds.has(link.from_id) || !claimIds.has(link.to_claim_id)) continue;

    if (fromType === 'claim') {
      // Claim-to-claim links only represent contradictions. Supporting links
      // must start at evidence, and a claim cannot contradict itself.
      if (link.relation !== 'contradicts' || link.from_id === link.to_claim_id) continue;
    }

    const direction = directionKey(link);
    if (seenDirections.has(direction)) continue;

    seenIds.add(link.id);
    seenDirections.add(direction);
    result.push(link);
  }

  return result;
}

function pushTo(map: Map<string, BoardLink[]>, key: string, link: BoardLink): void {
  const current = map.get(key);
  if (current) {
    current.push(link);
  } else {
    map.set(key, [link]);
  }
}

/**
 * Builds the resolution lookup used by the assessment. Only entries for valid
 * contradicting links are considered; duplicate entries keep their first valid
 * value and dangling/support resolutions are ignored.
 */
function resolutionsByLink(
  board: Board,
  links: BoardLink[],
): Map<string, BoardResolution> {
  const contradictionIds = new Set(
    links
      .filter((link) => link.relation === 'contradicts')
      .map((link) => link.id),
  );
  const result = new Map<string, BoardResolution>();

  for (const entry of board.resolutions ?? []) {
    if (!entry?.resolution || !contradictionIds.has(entry.link_id)) continue;
    if (result.has(entry.link_id)) continue;
    result.set(entry.link_id, entry.resolution);
  }

  return result;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Mirrors `BoardAssessment` from the backend.
 *
 * - `supported`: at least one supporting evidence link and no open contradiction.
 * - `disputed`: at least one open contradiction (evidence or claim-to-claim).
 * - `unsupported`: a claim without supporting evidence.
 *
 * A claim-to-claim contradiction marks both endpoints as disputed, while an
 * evidence contradiction only affects its target claim.
 */
export function assessBoard(board: Board): BoardAssessment {
  const links = validLinks(board);
  const resolutions = resolutionsByLink(board, links);
  const evidenceLinks = new Map<string, BoardLink[]>();
  const contradictions = new Map<string, BoardLink[]>();
  const unresolvedContradictions: BoardLink[] = [];

  for (const link of links) {
    const fromType = fromTypeOf(link);
    if (fromType === 'evidence') {
      pushTo(evidenceLinks, link.to_claim_id, link);
    }
    if (link.relation === 'contradicts') {
      pushTo(contradictions, link.to_claim_id, link);
      if (fromType === 'claim') {
        pushTo(contradictions, link.from_id, link);
      }
      if (isOpen(link, resolutions)) {
        unresolvedContradictions.push(link);
      }
    }
  }

  const claims: ClaimAssessment[] = board.claims.map((claim) => {
    const claimEvidence = evidenceLinks.get(claim.id) ?? [];
    const claimContradictions = contradictions.get(claim.id) ?? [];
    const unresolved = claimContradictions.filter((link) =>
      isOpen(link, resolutions),
    );
    const supportIds = unique(
      claimEvidence
        .filter((link) => link.relation === 'supports')
        .map((link) => link.from_id),
    );

    const status: ClaimStatus = unresolved.length
      ? 'disputed'
      : supportIds.length
        ? 'supported'
        : 'unsupported';

    return {
      claim,
      status,
      support_ids: supportIds,
      contradiction_ids: claimContradictions.map((link) => link.id),
      unresolved_ids: unresolved.map((link) => link.id),
      evidence_links: claimEvidence,
      contradictions: claimContradictions,
    };
  });

  return {
    claims,
    confirmed_claims: claims
      .filter((item) => item.status === 'supported')
      .map((item) => item.claim),
    unsourced_claims: claims
      .filter((item) => item.evidence_links.length === 0)
      .map((item) => item.claim),
    unsupported_claims: claims
      .filter((item) => item.support_ids.length === 0)
      .map((item) => item.claim),
    unresolved_contradictions: unresolvedContradictions,
    open_contradiction_count: unresolvedContradictions.length,
  };
}

/** Mirrors the four `board_filter` values from the backend UI schema. */
export function filterClaims(
  assessment: BoardAssessment,
  filter: BoardFilter,
): ClaimAssessment[] {
  return assessment.claims.filter((item) => {
    switch (filter) {
      case 'Без подтверждения':
        return item.support_ids.length === 0;
      case 'С противоречиями':
        return item.unresolved_ids.length > 0;
      case 'Без источников':
        return item.evidence_links.length === 0;
      case 'Все':
      default:
        return true;
    }
  });
}

function copyBoard(board: Board): Board {
  return {
    ...board,
    links: [...board.links],
    resolutions: [...(board.resolutions ?? [])],
  };
}

/**
 * Adds a link to a local board copy. Duplicate link IDs and duplicate directed
 * endpoints are ignored, matching the backend uniqueness rules. Endpoints are
 * not validated here; `assessBoard` ignores dangling links.
 */
export function addLink(board: Board, link: BoardLink): Board {
  const idExists = board.links.some((item) => item.id === link.id);
  const direction = directionKey(link);
  const directionExists = board.links.some(
    (item) => directionKey(item) === direction,
  );

  if (idExists || directionExists) {
    return copyBoard(board);
  }
  return {
    ...board,
    links: [...board.links, link],
    resolutions: [...(board.resolutions ?? [])],
  };
}

/** Removes a link and its resolution from a local board copy. */
export function removeLink(board: Board, linkId: string): Board {
  return {
    ...board,
    links: board.links.filter((link) => link.id !== linkId),
    resolutions: (board.resolutions ?? []).filter(
      (entry) => entry.link_id !== linkId,
    ),
  };
}

/**
 * Sets or reopens a resolution for a contradicting link. The separate
 * `resolutions` array is updated immutably, mirroring `apply_operation`:
 * existing entries for the link are replaced and the new one is appended.
 * Resolutions for non-contradiction links are ignored. The backend
 * additionally requires a note for `resolved`; the preview helper accepts an
 * omitted note.
 */
export function setResolution(
  board: Board,
  linkId: string,
  status: 'open' | 'resolved',
  note?: string,
): Board {
  const target = validLinks(board).find(
    (link) => link.id === linkId && link.relation === 'contradicts',
  );
  if (!target) {
    return copyBoard(board);
  }

  const resolution: BoardResolution =
    status === 'resolved'
      ? { status, note: note ?? null }
      : { status: 'open', note: null };

  return {
    ...board,
    links: [...board.links],
    resolutions: [
      ...(board.resolutions ?? []).filter((entry) => entry.link_id !== linkId),
      { link_id: linkId, resolution },
    ],
  };
}

/** Compact counts for the mini-app header. */
export function boardSummary(board: Board): BoardSummary {
  const assessment = assessBoard(board);
  return {
    claims: board.claims.length,
    sources: board.sources.length,
    evidence: board.evidence.length,
    unsourced: assessment.unsourced_claims.length,
    contradictions: assessment.open_contradiction_count,
    confirmed: assessment.confirmed_claims.length,
  };
}

/**
 * Human-readable warning data shown before handing the board back to chat.
 * Contradictions list the unique texts of claims touched by open conflicts.
 */
export function buildHandoffPreview(board: Board): HandoffPreview {
  const assessment = assessBoard(board);
  const claimsById = new Map(board.claims.map((claim) => [claim.id, claim]));
  const contradictions: string[] = [];
  const seen = new Set<string>();

  for (const link of assessment.unresolved_contradictions) {
    const claimIds =
      fromTypeOf(link) === 'claim'
        ? [link.from_id, link.to_claim_id]
        : [link.to_claim_id];
    for (const claimId of claimIds) {
      const text = claimsById.get(claimId)?.text;
      if (text && !seen.has(text)) {
        seen.add(text);
        contradictions.push(text);
      }
    }
  }

  return {
    confirmed: assessment.confirmed_claims.map((claim) => claim.text),
    unsourced: assessment.unsourced_claims.map((claim) => claim.text),
    contradictions,
  };
}
