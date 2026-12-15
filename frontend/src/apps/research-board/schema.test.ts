import { describe, expect, it } from 'vitest';
import type { Board } from '../../engines/researchBoard';
import type { Node } from '../../renderer/schema';
import { inspectSchema } from '../../renderer/schema';
import { buildResearchBoardSchema } from './schema';

const urbanTrees: Board = {
  title: 'Деревья и температура в городе',
  claims: [
    { id: 'summer-heat', text: 'Деревья снижают дневную температуру на изученных улицах.' },
    { id: 'night-heat', text: 'Деревья снижают ночную температуру на всех изученных улицах.' },
    { id: 'maintenance', text: 'Содержание новых деревьев снизит расходы города.' },
  ],
  sources: [
    {
      id: 'street-study',
      title: 'Учебный отчёт о температуре на улицах',
      url: 'https://example.org/daytime',
    },
    {
      id: 'night-survey',
      title: 'Учебные измерения ночной температуры',
      url: 'https://example.org/nighttime',
    },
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

const emptyBoard: Board = {
  title: 'Пустая доска',
  claims: [],
  sources: [],
  evidence: [],
  links: [],
  resolutions: [],
};

const allowedProps: Record<string, readonly string[]> = {
  text: ['text'],
  card: ['title'],
  'source-link': ['label', 'href'],
  filter: ['label', 'options', 'action', 'name'],
  form: ['label', 'action'],
  input: ['label', 'name', 'type', 'placeholder', 'value', 'min', 'max', 'step', 'required'],
};

function allNodes(nodes: Node[]): Node[] {
  const result: Node[] = [];
  for (const node of nodes) {
    result.push(node);
    if ('nodes' in node) result.push(...allNodes(node.nodes));
  }
  return result;
}

function textValues(nodes: Node[]): string[] {
  return allNodes(nodes)
    .filter((node): node is Extract<Node, { component_type: 'text' }> => node.component_type === 'text')
    .map((node) => node.props.text);
}

function schemaFor(board: Board, showContradictions = false) {
  return buildResearchBoardSchema({
    board,
    stateVersion: 7,
    filter: 'Все',
    showContradictions,
  });
}

describe('research board schema builder', () => {
  it('builds a schema accepted by inspectSchema', () => {
    const schema = schemaFor(urbanTrees);
    const inspection = inspectSchema(schema);

    expect(inspection, JSON.stringify(inspection.errors)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('contains cards, claim statuses, evidence source links and the contradiction counter', () => {
    const schema = schemaFor(urbanTrees);
    const nodes = allNodes(schema.nodes);
    const texts = textValues(schema.nodes);

    expect(nodes.some((node) => node.component_type === 'card')).toBe(true);
    expect(nodes.some((node) => node.component_type === 'source-link')).toBe(true);
    expect(
      nodes
        .filter((node) => node.component_type === 'source-link')
        .every((node) => /^https?:\/\//.test(node.props.href)),
    ).toBe(true);
    expect(texts).toContain('Статус: подтверждено');
    expect(texts).toContain('Статус: без подтверждения');
    expect(texts).toContain('Статус: есть противоречие');
    expect(texts).toContain('Нет источника');
    expect(texts).toContain('Неразрешённые противоречия: 1');
    expect(texts).toContain('state_version: 7');
    expect(texts.some((text) => text.includes('Подтверждено: 1'))).toBe(true);
    expect(texts.some((text) => text.includes('Без источников: 1'))).toBe(true);
  });

  it('exposes the filter and every mutation form with inputs', () => {
    const schema = schemaFor(urbanTrees);
    const nodes = allNodes(schema.nodes);

    const filter = nodes.find((node) => node.component_type === 'filter');
    expect(filter).toBeDefined();
    if (filter?.component_type === 'filter') {
      expect(filter.props.options).toEqual([
        'Все',
        'Без подтверждения',
        'С противоречиями',
        'Без источников',
      ]);
      expect(filter.props.action).toBe('filter_claims');
    }

    const formActions = new Set(
      nodes
        .filter((node): node is Extract<Node, { component_type: 'form' }> => node.component_type === 'form')
        .map((node) => node.props.action),
    );
    expect(formActions).toEqual(
      new Set([
        'add_claim',
        'update_claim',
        'add_source',
        'add_evidence',
        'add_link',
        'set_resolution',
        'delete_claim',
        'bulk_delete_links',
        'export',
        'handoff',
      ]),
    );

    const inputNames = new Set(
      nodes
        .filter((node): node is Extract<Node, { component_type: 'input' }> => node.component_type === 'input')
        .map((node) => node.props.name),
    );
    expect(inputNames).toEqual(
      new Set(['claim_text', 'source_title', 'source_url', 'excerpt', 'locator', 'note', 'link_ids']),
    );
    // The link form picks the start from a list instead of free-typing an id;
    // its type (evidence or claim) is inferred when the operation is built.
    const addLink = nodes.find(
      (node): node is Extract<Node, { component_type: 'form' }> =>
        node.component_type === 'form' && node.props.action === 'add_link',
    );
    const linkFilters = addLink?.nodes.filter(
      (node): node is Extract<Node, { component_type: 'filter' }> => node.component_type === 'filter',
    ) ?? [];
    expect(linkFilters.map((node) => node.props.name)).toEqual([
      'from_id',
      'to_claim_id',
      'relation',
    ]);
    // The claim editor lives on the card and in the forms; the form's select
    // names its source so the new text lands on the chosen claim.
    const updateClaim = nodes.find(
      (node): node is Extract<Node, { component_type: 'form' }> =>
        node.component_type === 'form' && node.props.action === 'update_claim',
    );
    const claimSelect = updateClaim?.nodes.find(
      (node): node is Extract<Node, { component_type: 'filter' }> => node.component_type === 'filter',
    );
    expect(claimSelect?.props).toMatchObject({ name: 'claim_id', action: 'select_update_claim' });
  });

  it('expands the open contradictions list without invalidating the schema', () => {
    const schema = schemaFor(urbanTrees, true);
    const inspection = inspectSchema(schema);
    const texts = textValues(schema.nodes);
    const cardTitles = allNodes(schema.nodes)
      .filter((node): node is Extract<Node, { component_type: 'card' }> => node.component_type === 'card')
      .map((node) => node.props.title);

    expect(inspection.valid).toBe(true);
    expect(cardTitles).toContain('Открытые противоречия');
    expect(texts.some((text) => text.includes('night-contradiction'))).toBe(true);
  });

  it('renders a safe fallback instead of a source-link for a non-http URL', () => {
    const board: Board = {
      ...emptyBoard,
      sources: [
        {
          id: 'unsafe',
          title: 'Некорректный источник',
          url: 'javascript:alert(1)',
        },
      ],
    };
    const schema = schemaFor(board);
    const nodes = allNodes(schema.nodes);

    expect(inspectSchema(schema).valid).toBe(true);
    expect(nodes.some((node) => node.component_type === 'source-link')).toBe(false);
    expect(textValues(schema.nodes).some((text) => text.includes('URL источника недоступен'))).toBe(true);
  });

  it('stays valid for an empty board and huge contradiction lists', () => {
    expect(inspectSchema(schemaFor(emptyBoard)).valid).toBe(true);

    const evidence = Array.from({ length: 105 }, (_, index) => ({
      id: `evidence-${index}`,
      source_id: 'source',
      excerpt: `Фрагмент ${index}`,
      locator: null,
    }));
    const links = evidence.map((item, index) => ({
      id: `link-${index}`,
      from_type: 'evidence' as const,
      from_id: item.id,
      to_claim_id: 'claim',
      relation: 'contradicts' as const,
    }));
    const largeBoard: Board = {
      title: 'Большая доска',
      claims: [{ id: 'claim', text: 'Единственное утверждение' }],
      sources: [{ id: 'source', title: 'Источник', url: 'https://example.org/source' }],
      evidence,
      links,
      resolutions: [],
    };

    const schema = schemaFor(largeBoard, true);
    expect(inspectSchema(schema).valid).toBe(true);
  });

  it('uses only supported props on every node', () => {
    const schema = schemaFor(urbanTrees, true);

    for (const node of allNodes(schema.nodes)) {
      const allowed = allowedProps[node.component_type];
      expect(allowed, node.component_type).toBeDefined();
      for (const key of Object.keys(node.props)) {
        expect(allowed, `${node.component_type}.${key}`).toContain(key);
      }
    }
  });
});
