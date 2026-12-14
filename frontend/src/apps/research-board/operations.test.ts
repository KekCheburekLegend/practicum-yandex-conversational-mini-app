import { describe, expect, it } from 'vitest';
import type { Board } from '../../engines/researchBoard';
import type { UIAction } from '../../renderer/SchemaRenderer';
import {
  FormActionError,
  isCriticalOperation,
  nextEntityId,
  operationFromAction,
} from './operations';

const board: Board = {
  title: 'Доска',
  claims: [
    { id: 'claim-a', text: 'Утверждение A' },
    { id: 'claim-b', text: 'Утверждение B' },
  ],
  sources: [
    { id: 'source-a', title: 'Источник A', url: 'https://example.org/a' },
  ],
  evidence: [
    { id: 'evidence-a', source_id: 'source-a', excerpt: 'Фрагмент', locator: null },
  ],
  links: [
    {
      id: 'link-a',
      from_type: 'evidence',
      from_id: 'evidence-a',
      to_claim_id: 'claim-a',
      relation: 'supports',
    },
    {
      id: 'link-b',
      from_type: 'evidence',
      from_id: 'evidence-a',
      to_claim_id: 'claim-b',
      relation: 'contradicts',
    },
  ],
  resolutions: [],
};

const NOW = 1_700_000_000_000;

function action(name: string, payload: UIAction['payload']): UIAction {
  return { app_id: 'research-board', action: name, payload };
}

describe('nextEntityId', () => {
  it('generates the requested timestamp form and avoids collisions', () => {
    expect(nextEntityId('claim', [], NOW)).toBe('claim-1700000000000');
    expect(nextEntityId('claim', ['claim-1700000000000'], NOW)).toBe(
      'claim-1700000000000-2',
    );
    expect(
      nextEntityId('claim', ['claim-1700000000000', 'claim-1700000000000-2'], NOW),
    ).toBe('claim-1700000000000-3');
  });
});

describe('operationFromAction', () => {
  it('maps add_claim and add_source with generated ids', () => {
    expect(
      operationFromAction(action('add_claim', { claim_text: '  Новое утверждение  ' }), board, NOW),
    ).toEqual({
      action: 'add_claim',
      claim: { id: 'claim-1700000000000', text: 'Новое утверждение' },
    });

    expect(
      operationFromAction(
        action('add_source', {
          source_title: ' Новый источник ',
          source_url: 'https://example.org/new',
        }),
        board,
        NOW,
      ),
    ).toEqual({
      action: 'add_source',
      source: {
        id: 'source-1700000000000',
        title: 'Новый источник',
        url: 'https://example.org/new',
      },
    });
  });

  it('maps add_evidence, add_link and set_resolution', () => {
    expect(
      operationFromAction(
        action('add_evidence', {
          source_id: 'source-a',
          excerpt: ' Новый фрагмент ',
          locator: ' Раздел 1 ',
        }),
        board,
        NOW,
      ),
    ).toEqual({
      action: 'add_evidence',
      evidence: {
        id: 'evidence-1700000000000',
        source_id: 'source-a',
        excerpt: 'Новый фрагмент',
        locator: 'Раздел 1',
      },
    });

    expect(
      operationFromAction(
        action('add_link', {
          from_type: 'claim',
          from_id: 'claim-a',
          to_claim_id: 'claim-b',
          relation: 'contradicts',
        }),
        board,
        NOW,
      ),
    ).toEqual({
      action: 'add_link',
      link: {
        id: 'link-1700000000000',
        from_type: 'claim',
        from_id: 'claim-a',
        to_claim_id: 'claim-b',
        relation: 'contradicts',
      },
    });

    expect(
      operationFromAction(
        action('set_resolution', {
          link_id: 'link-b',
          note: '  Выборка ограничена  ',
        }),
        board,
        NOW,
      ),
    ).toEqual({
      action: 'set_resolution',
      link_id: 'link-b',
      resolution: { status: 'resolved', note: 'Выборка ограничена' },
    });
  });

  it('maps critical operations and their confirmation requirement', () => {
    const deleteOperation = operationFromAction(
      action('delete_claim', { claim_id: 'claim-b' }),
      board,
      NOW,
    );
    const bulkOperation = operationFromAction(
      action('bulk_delete_links', { link_ids: ' link-a, link-b ' }),
      board,
      NOW,
    );
    const exportOperation = operationFromAction(action('export', {}), board, NOW);

    expect(deleteOperation).toEqual({ action: 'delete_claim', claim_id: 'claim-b' });
    expect(bulkOperation).toEqual({
      action: 'bulk_delete_links',
      link_ids: ['link-a', 'link-b'],
    });
    expect(exportOperation).toEqual({ action: 'export' });
    expect(isCriticalOperation(deleteOperation)).toBe(true);
    expect(isCriticalOperation(bulkOperation)).toBe(true);
    expect(isCriticalOperation(exportOperation)).toBe(true);
    expect(isCriticalOperation({ action: 'add_claim', claim: { id: 'x', text: 'X' } })).toBe(
      false,
    );
  });

  it('rejects invalid form input before calling the API', () => {
    const invalid = [
      action('add_claim', { claim_text: '   ' }),
      action('add_source', { source_title: 'Источник', source_url: 'ftp://example.org/a' }),
      action('add_evidence', { source_id: 'missing', excerpt: 'Фрагмент' }),
      action('add_link', {
        from_type: 'claim',
        from_id: 'claim-a',
        to_claim_id: 'claim-b',
        relation: 'supports',
      }),
      action('add_link', {
        from_type: 'evidence',
        from_id: 'evidence-a',
        to_claim_id: 'claim-a',
        relation: 'supports',
      }),
      action('set_resolution', { link_id: 'link-b', note: ' ' }),
      action('delete_claim', { claim_id: 'missing' }),
      action('bulk_delete_links', { link_ids: 'link-a' }),
      action('bulk_delete_links', { link_ids: 'link-a, link-a' }),
      action('unknown', {}),
    ];

    for (const value of invalid) {
      expect(() => operationFromAction(value, board, NOW)).toThrow(FormActionError);
    }
  });
});
