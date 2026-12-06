import { describe, expect, it } from 'vitest';
import { boardFromPayload, isBoardFilter, resolutionForLink } from './board';

describe('boardFromPayload', () => {
  it('normalizes a backend payload and defaults missing link from_type to evidence', () => {
    const board = boardFromPayload({
      title: '  Доска  ',
      claims: [{ id: 'a', text: 'A' }, { id: 1, text: 'broken' }],
      sources: [{ id: 's', title: 'Source', url: 'https://example.org/a' }],
      evidence: [{ id: 'e', source_id: 's', excerpt: 'Excerpt', locator: '' }],
      links: [
        { id: 'l', from_id: 'e', to_claim_id: 'a', relation: 'supports' },
        { id: 'broken', from_id: 'e', to_claim_id: 'a', relation: 'unknown' },
      ],
      resolutions: [
        {
          link_id: 'c',
          resolution: { status: 'resolved', note: '  Решено  ' },
        },
        { link_id: 'c', resolution: { status: 'unknown' } },
      ],
    });

    expect(board.title).toBe('Доска');
    expect(board.claims).toEqual([{ id: 'a', text: 'A' }]);
    expect(board.evidence).toEqual([
      { id: 'e', source_id: 's', excerpt: 'Excerpt', locator: null },
    ]);
    expect(board.links).toEqual([
      {
        id: 'l',
        from_type: 'evidence',
        from_id: 'e',
        to_claim_id: 'a',
        relation: 'supports',
      },
    ]);
    expect(board.resolutions).toEqual([
      { link_id: 'c', resolution: { status: 'resolved', note: 'Решено' } },
    ]);
    expect(resolutionForLink(board, 'c')).toEqual({
      status: 'resolved',
      note: 'Решено',
    });
  });

  it('falls back to an empty board for invalid payloads', () => {
    expect(boardFromPayload(null)).toEqual({
      title: 'Research Board',
      claims: [],
      sources: [],
      evidence: [],
      links: [],
      resolutions: [],
    });
  });
});

describe('isBoardFilter', () => {
  it('accepts only the four backend filter values', () => {
    expect(isBoardFilter('Все')).toBe(true);
    expect(isBoardFilter('Без источников')).toBe(true);
    expect(isBoardFilter('Все подряд')).toBe(false);
    expect(isBoardFilter(null)).toBe(false);
  });
});
