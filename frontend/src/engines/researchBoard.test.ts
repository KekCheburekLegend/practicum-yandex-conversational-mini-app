import { describe, expect, it } from 'vitest';
import {
  addLink,
  assessBoard,
  boardSummary,
  buildHandoffPreview,
  filterClaims,
  removeLink,
  setResolution,
  type Board,
  type ClaimAssessment,
} from './researchBoard';

const urbanTrees: Board = {
  title: 'Деревья и температура в городе',
  claims: [
    { id: 'summer-heat', text: 'Деревья снижают дневную температуру на изученных улицах.' },
    { id: 'night-heat', text: 'Деревья снижают ночную температуру на всех изученных улицах.' },
    { id: 'maintenance', text: 'Содержание новых деревьев снизит расходы города.' },
  ],
  sources: [
    { id: 'street-study', title: 'Учебный отчёт о температуре на улицах', url: 'https://example.org/daytime' },
    { id: 'night-survey', title: 'Учебные измерения ночной температуры', url: 'https://example.org/nighttime' },
  ],
  evidence: [
    {
      id: 'day-results',
      source_id: 'street-study',
      excerpt: 'На изученных улицах с деревьями было прохладнее днём.',
      locator: 'Раздел 2',
    },
    {
      id: 'night-results',
      source_id: 'night-survey',
      excerpt: 'На двух улицах ночная температура не отличалась от контрольной.',
      locator: 'Таблица 3',
    },
  ],
  links: [
    {
      id: 'day-support',
      from_type: 'evidence',
      from_id: 'day-results',
      to_claim_id: 'summer-heat',
      relation: 'supports',
    },
    {
      id: 'night-contradiction',
      from_type: 'evidence',
      from_id: 'night-results',
      to_claim_id: 'night-heat',
      relation: 'contradicts',
    },
  ],
  resolutions: [],
};

function assessed(board: Board, claimId: string): ClaimAssessment {
  const item = assessBoard(board).claims.find((claim) => claim.claim.id === claimId);
  if (!item) throw new Error(`Claim ${claimId} is missing from the assessment`);
  return item;
}

const emptyBoard: Board = {
  title: 'Пустая доска',
  claims: [],
  sources: [],
  evidence: [],
  links: [],
  resolutions: [],
};

describe('assessBoard', () => {
  it('assesses the urban-trees fixture', () => {
    const assessment = assessBoard(urbanTrees);

    expect(assessment.claims.map((item) => item.claim.id)).toEqual([
      'summer-heat',
      'night-heat',
      'maintenance',
    ]);
    expect(assessment.confirmed_claims.map((claim) => claim.id)).toEqual(['summer-heat']);
    expect(assessment.unsourced_claims.map((claim) => claim.id)).toEqual(['maintenance']);
    expect(assessment.unsupported_claims.map((claim) => claim.id)).toEqual([
      'night-heat',
      'maintenance',
    ]);
    expect(assessment.unresolved_contradictions.map((link) => link.id)).toEqual([
      'night-contradiction',
    ]);
    expect(assessment.open_contradiction_count).toBe(1);
  });

  it('marks supported, disputed and unsupported claims with their ids', () => {
    const summer = assessed(urbanTrees, 'summer-heat');
    const night = assessed(urbanTrees, 'night-heat');
    const maintenance = assessed(urbanTrees, 'maintenance');

    expect(summer.status).toBe('supported');
    expect(summer.support_ids).toEqual(['day-results']);
    expect(summer.contradiction_ids).toEqual([]);
    expect(summer.unresolved_ids).toEqual([]);
    expect(summer.evidence_links.map((link) => link.id)).toEqual(['day-support']);

    expect(night.status).toBe('disputed');
    expect(night.support_ids).toEqual([]);
    expect(night.contradiction_ids).toEqual(['night-contradiction']);
    expect(night.unresolved_ids).toEqual(['night-contradiction']);
    expect(night.evidence_links.map((link) => link.id)).toEqual(['night-contradiction']);

    expect(maintenance.status).toBe('unsupported');
    expect(maintenance.evidence_links).toEqual([]);
    expect(maintenance.contradictions).toEqual([]);
  });

  it('reads the separate backend resolutions and treats a missing entry as open', () => {
    const night = assessed(urbanTrees, 'night-heat');
    expect(urbanTrees.resolutions).toEqual([]);
    expect(night.unresolved_ids).toEqual(['night-contradiction']);

    const backendResolved: Board = {
      ...urbanTrees,
      resolutions: [
        {
          link_id: 'night-contradiction',
          resolution: {
            status: 'resolved',
            note: 'Измерения относятся к двум улицам.',
          },
        },
      ],
    };
    const backendNight = assessed(backendResolved, 'night-heat');
    expect(backendNight.unresolved_ids).toEqual([]);
    expect(backendNight.status).toBe('unsupported');
    expect(assessBoard(backendResolved).open_contradiction_count).toBe(0);

    const resolved = setResolution(
      urbanTrees,
      'night-contradiction',
      'resolved',
      'Измерения относятся к двум улицам.',
    );
    const resolvedNight = assessed(resolved, 'night-heat');
    expect(resolved.resolutions).toEqual([
      {
        link_id: 'night-contradiction',
        resolution: {
          status: 'resolved',
          note: 'Измерения относятся к двум улицам.',
        },
      },
    ]);
    expect(resolved.links[1]).not.toHaveProperty('resolution');
    expect(resolvedNight.unresolved_ids).toEqual([]);
    expect(resolvedNight.status).toBe('unsupported');
    expect(assessBoard(resolved).open_contradiction_count).toBe(0);

    const reopened = setResolution(resolved, 'night-contradiction', 'open');
    const reopenedNight = assessed(reopened, 'night-heat');
    expect(reopenedNight.unresolved_ids).toEqual(['night-contradiction']);
    expect(reopenedNight.status).toBe('disputed');
    expect(reopened.resolutions).toEqual([
      {
        link_id: 'night-contradiction',
        resolution: { status: 'open', note: null },
      },
    ]);
    expect(assessBoard(reopened).open_contradiction_count).toBe(1);
  });

  it('keeps a claim disputed when support is added during an open contradiction', () => {
    const supportedNight = addLink(urbanTrees, {
      id: 'extra-night-support',
      from_type: 'evidence',
      from_id: 'day-results',
      to_claim_id: 'night-heat',
      relation: 'supports',
    });

    expect(assessed(supportedNight, 'night-heat').support_ids).toEqual(['day-results']);
    expect(assessed(supportedNight, 'night-heat').status).toBe('disputed');

    const resolved = setResolution(supportedNight, 'night-contradiction', 'resolved', 'Проверено');
    expect(assessed(resolved, 'night-heat').status).toBe('supported');

    const reopened = setResolution(resolved, 'night-contradiction', 'open');
    expect(assessed(reopened, 'night-heat').status).toBe('disputed');
  });

  it('turns a supported claim into disputed and back when a claim-claim contradiction is toggled', () => {
    const board: Board = {
      title: 'Two claims',
      claims: [
        { id: 'a', text: 'Утверждение A' },
        { id: 'b', text: 'Утверждение B' },
      ],
      sources: [],
      evidence: [],
      links: [
        {
          id: 'a-b',
          from_type: 'claim',
          from_id: 'a',
          to_claim_id: 'b',
          relation: 'contradicts',
        },
      ],
      resolutions: [],
    };

    const disputed = assessBoard(board);
    const a = disputed.claims.find((item) => item.claim.id === 'a');
    const b = disputed.claims.find((item) => item.claim.id === 'b');
    expect(a?.status).toBe('disputed');
    expect(b?.status).toBe('disputed');
    expect(a?.contradiction_ids).toEqual(['a-b']);
    expect(b?.contradiction_ids).toEqual(['a-b']);
    expect(disputed.open_contradiction_count).toBe(1);

    const resolved = setResolution(board, 'a-b', 'resolved', 'Источники согласованы');
    expect(assessed(resolved, 'a').status).toBe('unsupported');
    expect(assessed(resolved, 'b').status).toBe('unsupported');
    expect(assessBoard(resolved).open_contradiction_count).toBe(0);
  });

  it('ignores dangling and invalid links', () => {
    const board: Board = {
      title: 'Broken links',
      claims: [
        { id: 'known', text: 'Известное утверждение' },
        { id: 'known-2', text: 'Второе утверждение' },
      ],
      sources: [],
      evidence: [],
      links: [
        {
          id: 'missing-evidence',
          from_type: 'evidence',
          from_id: 'ghost-evidence',
          to_claim_id: 'known',
          relation: 'supports',
        },
        {
          id: 'unknown-source-claim',
          from_type: 'claim',
          from_id: 'ghost-claim',
          to_claim_id: 'known',
          relation: 'contradicts',
        },
        {
          id: 'missing-target',
          from_type: 'evidence',
          from_id: 'ghost-evidence',
          to_claim_id: 'ghost-target',
          relation: 'contradicts',
        },
        {
          id: 'self-contradiction',
          from_type: 'claim',
          from_id: 'known',
          to_claim_id: 'known',
          relation: 'contradicts',
        },
        {
          id: 'claim-supports',
          from_type: 'claim',
          from_id: 'known',
          to_claim_id: 'known-2',
          relation: 'supports',
        },
      ],
      resolutions: [],
    };

    const assessment = assessBoard(board);
    expect(assessment.claims.every((item) => item.evidence_links.length === 0)).toBe(true);
    expect(assessment.claims.every((item) => item.contradictions.length === 0)).toBe(true);
    expect(assessment.claims.every((item) => item.status === 'unsupported')).toBe(true);
    expect(assessment.unresolved_contradictions).toEqual([]);
    expect(assessment.open_contradiction_count).toBe(0);
  });

  it('deduplicates duplicate link ids and duplicate directions', () => {
    const board: Board = {
      ...urbanTrees,
      links: [
        urbanTrees.links[0]!,
        { ...urbanTrees.links[0]!, id: 'day-support-copy' },
        urbanTrees.links[1]!,
        { ...urbanTrees.links[1]! },
      ],
    };

    const assessment = assessBoard(board);
    const summer = assessment.claims.find((item) => item.claim.id === 'summer-heat');
    const night = assessment.claims.find((item) => item.claim.id === 'night-heat');

    expect(summer?.support_ids).toEqual(['day-results']);
    expect(summer?.evidence_links).toHaveLength(1);
    expect(night?.unresolved_ids).toEqual(['night-contradiction']);
    expect(assessment.open_contradiction_count).toBe(1);
  });

  it('ignores resolutions for dangling links and keeps the first duplicate entry', () => {
    const board: Board = {
      ...urbanTrees,
      resolutions: [
        {
          link_id: 'missing-link',
          resolution: { status: 'resolved', note: 'Нет такой связи' },
        },
        {
          link_id: 'day-support',
          resolution: { status: 'resolved', note: 'Поддержка не противоречие' },
        },
        {
          link_id: 'night-contradiction',
          resolution: { status: 'resolved', note: 'Первое решение' },
        },
        {
          link_id: 'night-contradiction',
          resolution: { status: 'open', note: null },
        },
      ],
    };

    const assessment = assessBoard(board);
    const night = assessment.claims.find((item) => item.claim.id === 'night-heat');
    expect(night?.unresolved_ids).toEqual([]);
    expect(assessment.open_contradiction_count).toBe(0);
  });

  it('handles an empty board', () => {
    const assessment = assessBoard(emptyBoard);

    expect(assessment).toEqual({
      claims: [],
      confirmed_claims: [],
      unsourced_claims: [],
      unsupported_claims: [],
      unresolved_contradictions: [],
      open_contradiction_count: 0,
    });
    expect(filterClaims(assessment, 'Все')).toEqual([]);
    expect(boardSummary(emptyBoard)).toEqual({
      claims: 0,
      sources: 0,
      evidence: 0,
      unsourced: 0,
      contradictions: 0,
      confirmed: 0,
    });
    expect(buildHandoffPreview(emptyBoard)).toEqual({
      confirmed: [],
      unsourced: [],
      contradictions: [],
    });
  });
});

describe('filterClaims', () => {
  it('returns the expected claims for every filter', () => {
    const assessment = assessBoard(urbanTrees);

    expect(filterClaims(assessment, 'Все').map((item) => item.claim.id)).toEqual([
      'summer-heat',
      'night-heat',
      'maintenance',
    ]);
    expect(filterClaims(assessment, 'Без подтверждения').map((item) => item.claim.id)).toEqual([
      'night-heat',
      'maintenance',
    ]);
    expect(filterClaims(assessment, 'С противоречиями').map((item) => item.claim.id)).toEqual([
      'night-heat',
    ]);
    expect(filterClaims(assessment, 'Без источников').map((item) => item.claim.id)).toEqual([
      'maintenance',
    ]);
  });

  it('follows status changes after resolving a contradiction and adding a source', () => {
    const resolved = setResolution(urbanTrees, 'night-contradiction', 'resolved', 'Проверено');
    expect(filterClaims(assessBoard(resolved), 'С противоречиями')).toEqual([]);

    const withSource = addLink(resolved, {
      id: 'maintenance-support',
      from_type: 'evidence',
      from_id: 'day-results',
      to_claim_id: 'maintenance',
      relation: 'supports',
    });
    expect(filterClaims(assessBoard(withSource), 'Без источников')).toEqual([]);
    expect(filterClaims(assessBoard(withSource), 'Без подтверждения').map((item) => item.claim.id)).toEqual([
      'night-heat',
    ]);
  });
});

describe('local board mutations', () => {
  it('adds and removes a support link without mutating the original board', () => {
    const snapshot = structuredClone(urbanTrees);
    const link = {
      id: 'maintenance-support',
      from_type: 'evidence' as const,
      from_id: 'day-results',
      to_claim_id: 'maintenance',
      relation: 'supports' as const,
    };

    const added = addLink(urbanTrees, link);
    expect(added).not.toBe(urbanTrees);
    expect(added.links).not.toBe(urbanTrees.links);
    expect(added.links).toHaveLength(3);
    expect(assessed(added, 'maintenance').status).toBe('supported');
    expect(assessed(added, 'maintenance').support_ids).toEqual(['day-results']);

    const removed = removeLink(added, 'maintenance-support');
    expect(removed).not.toBe(added);
    expect(removed.links).toHaveLength(2);
    expect(assessed(removed, 'maintenance').status).toBe('unsupported');
    expect(urbanTrees).toEqual(snapshot);
  });

  it('ignores duplicate links when adding', () => {
    const byId = addLink(urbanTrees, urbanTrees.links[0]!);
    const byDirection = addLink(urbanTrees, {
      ...urbanTrees.links[0]!,
      id: 'another-support',
    });

    expect(byId.links).toHaveLength(2);
    expect(byDirection.links).toHaveLength(2);
    expect(byId).not.toBe(urbanTrees);
    expect(byId.links).not.toBe(urbanTrees.links);
    expect(urbanTrees.links).toHaveLength(2);
  });

  it('sets and reopens a resolution without mutating intermediate boards', () => {
    const encoded = structuredClone(urbanTrees);
    const resolved = setResolution(
      urbanTrees,
      'night-contradiction',
      'resolved',
      'Ограничение выборки',
    );

    expect(resolved).not.toBe(urbanTrees);
    expect(resolved.links).not.toBe(urbanTrees.links);
    expect(resolved.resolutions).not.toBe(urbanTrees.resolutions);
    expect(urbanTrees).toEqual(encoded);
    expect(encoded.resolutions).toEqual([]);

    const reopened = setResolution(resolved, 'night-contradiction', 'open');
    expect(reopened).not.toBe(resolved);
    expect(assessed(resolved, 'night-heat').status).toBe('unsupported');
    expect(assessed(reopened, 'night-heat').status).toBe('disputed');
    expect(resolved.resolutions).toEqual([
      {
        link_id: 'night-contradiction',
        resolution: { status: 'resolved', note: 'Ограничение выборки' },
      },
    ]);
  });

  it('ignores resolutions for supports links and unknown ids', () => {
    const supportResolution = setResolution(urbanTrees, 'day-support', 'resolved', 'Нельзя');
    const unknownResolution = setResolution(urbanTrees, 'missing-link', 'resolved', 'Нельзя');
    const danglingBoard: Board = {
      ...urbanTrees,
      links: [
        ...urbanTrees.links,
        {
          id: 'dangling-contradiction',
          from_type: 'evidence',
          from_id: 'ghost-evidence',
          to_claim_id: 'night-heat',
          relation: 'contradicts',
        },
      ],
    };
    const danglingResolution = setResolution(
      danglingBoard,
      'dangling-contradiction',
      'resolved',
      'Нельзя',
    );

    expect(supportResolution).not.toBe(urbanTrees);
    expect(supportResolution.links).toEqual(urbanTrees.links);
    expect(supportResolution.resolutions).toEqual([]);
    expect(unknownResolution.links).toEqual(urbanTrees.links);
    expect(unknownResolution.resolutions).toEqual([]);
    expect(danglingResolution.resolutions).toEqual([]);
    expect(urbanTrees.resolutions).toEqual([]);
  });

  it('replaces prior resolution entries for the same link', () => {
    const board: Board = {
      ...urbanTrees,
      resolutions: [
        {
          link_id: 'night-contradiction',
          resolution: { status: 'open', note: null },
        },
        {
          link_id: 'night-contradiction',
          resolution: { status: 'resolved', note: 'Старое решение' },
        },
      ],
    };

    const resolved = setResolution(board, 'night-contradiction', 'resolved', 'Новое решение');
    expect(resolved.resolutions).toEqual([
      {
        link_id: 'night-contradiction',
        resolution: { status: 'resolved', note: 'Новое решение' },
      },
    ]);
    expect(board.resolutions).toHaveLength(2);
  });

  it('accepts a resolved status without a note in the preview', () => {
    const resolved = setResolution(urbanTrees, 'night-contradiction', 'resolved');
    const night = assessed(resolved, 'night-heat');

    expect(resolved.resolutions).toEqual([
      {
        link_id: 'night-contradiction',
        resolution: { status: 'resolved', note: null },
      },
    ]);
    expect(night.status).toBe('unsupported');
    expect(assessBoard(resolved).open_contradiction_count).toBe(0);
  });

  it('clears a disputed claim when its contradiction and resolution are removed', () => {
    const resolved = setResolution(urbanTrees, 'night-contradiction', 'resolved', 'Проверено');
    const removed = removeLink(resolved, 'night-contradiction');

    expect(removed.resolutions).toEqual([]);
    expect(removed.links).toHaveLength(1);
    expect(assessed(removed, 'night-heat').status).toBe('unsupported');
    expect(assessBoard(removed).open_contradiction_count).toBe(0);
    expect(assessed(urbanTrees, 'night-heat').status).toBe('disputed');
    expect(urbanTrees.links).toHaveLength(2);
  });
});

describe('boardSummary', () => {
  it('summarizes the fixture and reflects resolved contradictions', () => {
    expect(boardSummary(urbanTrees)).toEqual({
      claims: 3,
      sources: 2,
      evidence: 2,
      unsourced: 1,
      contradictions: 1,
      confirmed: 1,
    });

    const resolved = setResolution(urbanTrees, 'night-contradiction', 'resolved', 'Проверено');
    expect(boardSummary(resolved)).toEqual({
      claims: 3,
      sources: 2,
      evidence: 2,
      unsourced: 1,
      contradictions: 0,
      confirmed: 1,
    });
  });
});

describe('buildHandoffPreview', () => {
  it('lists confirmed and unsourced claim texts plus open conflicts', () => {
    const preview = buildHandoffPreview(urbanTrees);

    expect(preview.confirmed).toEqual([
      'Деревья снижают дневную температуру на изученных улицах.',
    ]);
    expect(preview.unsourced).toEqual([
      'Содержание новых деревьев снизит расходы города.',
    ]);
    expect(preview.contradictions).toEqual([
      'Деревья снижают ночную температуру на всех изученных улицах.',
    ]);

    const resolved = setResolution(urbanTrees, 'night-contradiction', 'resolved', 'Проверено');
    expect(buildHandoffPreview(resolved).contradictions).toEqual([]);
  });

  it('includes both claims of an unresolved claim-claim contradiction exactly once', () => {
    const board: Board = {
      title: 'Conflict',
      claims: [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
        { id: 'c', text: 'C' },
      ],
      sources: [],
      evidence: [],
      links: [
        { id: 'a-b', from_type: 'claim', from_id: 'a', to_claim_id: 'b', relation: 'contradicts' },
        { id: 'b-c', from_type: 'claim', from_id: 'b', to_claim_id: 'c', relation: 'contradicts' },
      ],
      resolutions: [],
    };

    expect(buildHandoffPreview(board).contradictions).toEqual(['A', 'B', 'C']);
  });
});
