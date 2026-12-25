import {
  assessBoard,
  boardSummary,
  buildHandoffPreview,
  filterClaims,
  type Board,
  type BoardFilter,
  type BoardLink,
  type BoardSource,
  type ClaimAssessment,
} from '../../engines/researchBoard';
import type { Node, UISchema } from '../../renderer/schema';
import { resolutionForLink } from './board';

export interface ResearchBoardSchemaInput {
  board: Board;
  stateVersion: number;
  filter: BoardFilter;
  showContradictions: boolean;
}

const FILTER_OPTIONS: BoardFilter[] = [
  'Все',
  'Без подтверждения',
  'С противоречиями',
  'Без источников',
];

const STATUS_LABELS: Record<ClaimAssessment['status'], string> = {
  supported: 'подтверждено',
  unsupported: 'без подтверждения',
  disputed: 'есть противоречие',
};

const TEXT_LIMIT = 9000;
const ENTITY_TEXT_LIMIT = 4000;
const GROUP_SIZE = 40;

function clip(value: string, limit = TEXT_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function textNode(value: string): Node {
  return { component_type: 'text', props: { text: clip(value) } };
}

function card(title: string, nodes: Node[]): Node {
  return {
    component_type: 'card',
    props: { title: clip(title, ENTITY_TEXT_LIMIT) },
    nodes,
  };
}

function form(label: string, action: string, nodes: Node[] = []): Node {
  return { component_type: 'form', props: { label: clip(label), action }, nodes };
}

function input(
  label: string,
  name: string,
  type: 'text' | 'number',
  props: { placeholder?: string; required?: boolean; value?: string } = {},
): Node {
  return {
    component_type: 'input',
    props: { label: clip(label), name, type, ...props },
  };
}
function filter(
  label: string,
  name: string,
  options: string[],
  action: string,
  initial?: string,
): Node {
  return {
    component_type: 'filter',
    props: {
      label: clip(label),
      name,
      options: options.slice(0, 100).map((option) => clip(option)),
      action,
      ...(initial ? { value: clip(initial) } : {}),
    },
  };
}

function sourceLinkNode(source: BoardSource): Node[] {
  const href = safeHttpUrl(source.url);
  const title = clip(source.title);
  if (!href) {
    return [
      textNode(`Источник: ${title}`),
      textNode(`URL источника недоступен: ${clip(source.url, 500)}`),
    ];
  }
  return [
    {
      component_type: 'source-link',
      props: { label: title, href },
    },
  ];
}

function safeHttpUrl(value: string): string | null {
  if (value.length > 2000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return value;
  } catch {
    return null;
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function groupedCards(title: string, cards: Node[]): Node[] {
  if (cards.length === 0) return [];
  const groups = chunk(cards, GROUP_SIZE);
  return groups.map((group, index) =>
    card(groups.length === 1 ? title : `${title} (${index + 1}/${groups.length})`, group),
  );
}

function resolutionText(board: Board, link: BoardLink): string {
  const resolution = resolutionForLink(board, link.id);
  if (resolution?.status === 'resolved') {
    return `Статус противоречия: решено — ${resolution.note ?? 'примечание не указано'}`;
  }
  return 'Статус противоречия: открыто';
}

function evidenceCard(link: BoardLink, board: Board): Node {
  const evidence = board.evidence.find((item) => item.id === link.from_id);
  const title =
    link.relation === 'supports'
      ? 'Поддерживающее доказательство'
      : 'Противоречащее доказательство';
  if (!evidence) {
    return card(title, [textNode(`Фрагмент ${link.from_id} недоступен на доске.`)]);
  }

  const source = board.sources.find((item) => item.id === evidence.source_id);
  const nodes: Node[] = source
    ? [...sourceLinkNode(source), textNode(`ID источника: ${source.id}`)]
    : [textNode(`Источник ${evidence.source_id} не найден.`)];
  nodes.push(textNode(evidence.excerpt));
  if (evidence.locator) nodes.push(textNode(`Локатор: ${evidence.locator}`));
  if (link.relation === 'contradicts') nodes.push(textNode(resolutionText(board, link)));
  return card(title, nodes);
}

function claimContradictionCard(link: BoardLink, claimId: string, board: Board): Node {
  const otherClaimId =
    link.from_type === 'claim' && link.from_id === claimId
      ? link.to_claim_id
      : link.from_id;
  const otherClaim = board.claims.find((claim) => claim.id === otherClaimId);
  return card('Противоречащее утверждение', [
    textNode(otherClaim?.text ?? `Утверждение ${otherClaimId}`),
    textNode(`Связь: ${link.id}`),
    textNode(resolutionText(board, link)),
  ]);
}

function claimCard(item: ClaimAssessment, board: Board): Node {
  const nodes: Node[] = [textNode(`Статус: ${STATUS_LABELS[item.status]}`)];
  if (item.evidence_links.length === 0) nodes.push(textNode('Нет источника'));

  nodes.push(
    ...groupedCards(
      'Доказательства',
      item.evidence_links.map((link) => evidenceCard(link, board)),
    ),
  );

  const seen = new Set<string>();
  const conflicts: Node[] = [];
  for (const link of item.contradictions) {
    if (link.from_type !== 'claim' || seen.has(link.id)) continue;
    seen.add(link.id);
    conflicts.push(claimContradictionCard(link, item.claim.id, board));
  }
  nodes.push(...groupedCards('Противоречия между утверждениями', conflicts));

  return card(item.claim.text, nodes);
}

function sourceCard(source: BoardSource, board: Board): Node {
  const evidenceCount = board.evidence.filter((item) => item.source_id === source.id).length;
  return card(source.title, [
    ...sourceLinkNode(source),
    textNode(`ID источника: ${source.id}`),
    textNode(`Фрагментов доказательств: ${evidenceCount}`),
  ]);
}

function openContradictionCard(link: BoardLink, board: Board): Node {
  const target = board.claims.find((claim) => claim.id === link.to_claim_id);
  let description: string;
  if (link.from_type === 'claim') {
    const origin = board.claims.find((claim) => claim.id === link.from_id);
    description = `${origin?.text ?? link.from_id} ↔ ${target?.text ?? link.to_claim_id}`;
  } else {
    const evidence = board.evidence.find((item) => item.id === link.from_id);
    description = `${evidence?.excerpt ?? link.from_id} → ${target?.text ?? link.to_claim_id}`;
  }
  return card(`Противоречие ${link.id}`, [
    textNode(description),
    textNode('Статус: открыто'),
  ]);
}

function headerCard(
  board: Board,
  inputModel: ResearchBoardSchemaInput,
  summary: ReturnType<typeof boardSummary>,
  openLinks: BoardLink[],
): Node {
  const nodes: Node[] = [
    textNode(`state_version: ${inputModel.stateVersion}`),
    textNode(
      `Утверждения: ${summary.claims} · Источники: ${summary.sources} · Доказательства: ${summary.evidence}`,
    ),
    textNode(`Подтверждено: ${summary.confirmed} · Без источников: ${summary.unsourced}`),
    textNode(`Неразрешённые противоречия: ${summary.contradictions}`),
    filter('Фильтр утверждений', 'board_filter', FILTER_OPTIONS, 'filter_claims'),
    textNode(`Текущий фильтр: ${inputModel.filter}`),
  ];

  if (inputModel.showContradictions) {
    if (openLinks.length === 0) {
      nodes.push(card('Открытые противоречия', [textNode('Нет открытых противоречий')]));
    } else {
      nodes.push(
        ...groupedCards(
          'Открытые противоречия',
          openLinks.map((link) => openContradictionCard(link, board)),
        ),
      );
    }
  }
  return card(board.title, nodes);
}

function claimsCard(
  visibleClaims: ClaimAssessment[],
  board: Board,
  filterValue: BoardFilter,
): Node {
  const nodes = visibleClaims.length
    ? visibleClaims.map((item) => claimCard(item, board))
    : [textNode(`Нет утверждений для фильтра «${filterValue}»`)];
  return card('Утверждения', nodes);
}

function sourcesCard(board: Board): Node {
  return card(
    'Источники',
    board.sources.length
      ? board.sources.map((source) => sourceCard(source, board))
      : [textNode('Нет источников')],
  );
}

function addClaimForm(): Node {
  return form('Добавить утверждение', 'add_claim', [
    input('Текст утверждения', 'claim_text', 'text', {
      placeholder: 'Что утверждает исследование?',
      required: true,
    }),
    textNode('ID утверждения будет создан автоматически.'),
  ]);
}

/** Edit an existing claim: pick it by id, type the new wording. */
function updateClaimForm(board: Board): Node {
  return form('Изменить утверждение', 'update_claim', [
    filter(
      'Утверждение',
      'claim_id',
      board.claims.map((item) => item.id),
      'select_update_claim',
    ),
    input('Новая формулировка', 'claim_text', 'text', {
      placeholder: 'Новый текст утверждения',
      required: true,
    }),
  ]);
}

function addSourceForm(): Node {  return form('Добавить источник', 'add_source', [
    input('Название источника', 'source_title', 'text', {
      placeholder: 'Например, отчёт городской администрации',
      required: true,
    }),
    input('URL источника (http/https)', 'source_url', 'text', {
      placeholder: 'https://example.org/report',
      required: true,
    }),
  ]);
}

function addEvidenceForm(board: Board): Node {
  const sourceHint = board.sources
    .map((source) => `${source.id} — ${source.title}`)
    .join('; ');
  return form('Добавить доказательство', 'add_evidence', [
    textNode(`Доступные источники: ${clip(sourceHint, 3000)}`),
    filter(
      'Источник',
      'source_id',
      board.sources.map((source) => source.id),
      'select_evidence_source',
    ),
    input('Фрагмент доказательства', 'excerpt', 'text', {
      placeholder: 'Короткая цитата или наблюдение',
      required: true,
    }),
    input('Локатор (необязательно)', 'locator', 'text', {
      placeholder: 'Раздел, страница или таблица',
    }),
  ]);
}

function addLinkForm(
  board: Board,
  focusClaimId?: string | null,
  relation?: 'supports' | 'contradicts',
): Node {
  const claimHint = board.claims.map((claim) => `${claim.id} — ${clip(claim.text, 180)}`).join('; ');
  const evidenceHint = board.evidence
    .map((item) => `${item.id} — ${clip(item.excerpt, 120)}`)
    .join('; ');
  const fromOptions = [
    ...board.evidence.map((item) => item.id),
    ...board.claims.map((claim) => claim.id),
  ].filter((id, index, all) => all.indexOf(id) === index);
  return form('Добавить связь', 'add_link', [
    textNode(`Доказательства: ${clip(evidenceHint, 3000)}`),
    textNode(`Утверждения: ${clip(claimHint, 3000)}`),
    filter(
      'Начало связи: доказательство или утверждение',
      'from_id',
      fromOptions,
      'select_link_from_id',
    ),
    filter(
      'Утверждение-цель',
      'to_claim_id',
      board.claims.map((claim) => claim.id),
      'select_link_to_claim',
      focusClaimId ?? undefined,
    ),
    filter(
      'Отношение',
      'relation',
      ['supports', 'contradicts'],
      'select_link_relation',
      relation,
    ),
    textNode(
      'supports — доказательство подтверждает цель. contradicts — доказательство или утверждение противоречит цели.',
    ),
    textNode('Связь между утверждениями допустима только как contradicts.'),
  ]);
}

function resolutionForm(
  board: Board,
  contradictions: BoardLink[],
  part?: { index: number; total: number },
  focusLinkId?: string | null,
): Node {
  const hint = contradictions
    .map((link) => {
      const resolution = resolutionForLink(board, link.id);
      return `${link.id} (${resolution?.status === 'resolved' ? 'решено' : 'открыто'})`;
    })
    .join(', ');
  const label = part
    ? `Разрешить противоречие (${part.index}/${part.total})`
    : 'Разрешить противоречие';
  return form(label, 'set_resolution', [
    textNode(`Противоречия: ${clip(hint, 3000)}`),
    filter(
      'Связь-противоречие',
      'link_id',
      contradictions.map((link) => link.id),
      'select_resolution_link',
      focusLinkId ?? undefined,
    ),
    input('Примечание к решению', 'note', 'text', {
      placeholder: 'Почему противоречие можно считать снятым',
      required: true,
    }),
  ]);
}

function deleteClaimForm(board: Board): Node {
  return form('Удалить утверждение', 'delete_claim', [
    textNode('Критическое действие: потребуется подтверждение. Связи и решения утверждения также будут удалены.'),
    filter(
      'Утверждение',
      'claim_id',
      board.claims.map((claim) => claim.id),
      'select_delete_claim',
    ),
  ]);
}

function bulkDeleteLinksForm(board: Board): Node {
  const linkHint = board.links.map((link) => link.id).join(', ');
  return form('Удалить связи', 'bulk_delete_links', [
    textNode('Критическое действие: потребуется подтверждение.'),
    textNode(`Связи на доске: ${clip(linkHint, 3000)}`),
    input('ID связей через запятую (минимум две)', 'link_ids', 'text', {
      placeholder: 'day-support, night-contradiction',
      required: true,
    }),
  ]);
}

function exportForm(): Node {
  return form('Экспортировать доску', 'export', [
    textNode('Критическое действие: потребуется подтверждение. Экспорт не меняет версию доски.'),
  ]);
}

function handoffForm(
  preview: ReturnType<typeof buildHandoffPreview>,
): Node {
  const nodes = [
    textNode(
      `Подтверждено: ${preview.confirmed.length} · Без источников: ${preview.unsourced.length}`,
    ),
  ];
  if (preview.unsourced.length > 0) {
    nodes.push(textNode('Перед возвратом появится предупреждение о утверждениях без источников.'));
  }
  return form('Вернуть итог в чат', 'handoff', nodes);
}

/**
 * Builds the read-only board report: header stats and the open contradiction
 * list. Everything the canvas already shows is skipped, and forms live in
 * `buildResearchBoardPanel`.
 */
export function buildResearchBoardReport(
  inputModel: ResearchBoardSchemaInput,
): UISchema {
  const { board } = inputModel;
  const summary = boardSummary(board);
  const openLinks = board.links.filter((link) => link.relation === 'contradicts');
  return {
    schema_version: '1.0',
    app_id: 'research-board',
    nodes: [headerCard(board, inputModel, summary, openLinks)],
  };
}

/** Forms the board opens from a canvas button or the tools row. */
export type ResearchBoardPanel =
  | 'claim'
  | 'claim-edit'
  | 'source'
  | 'evidence'
  | 'link'
  | 'resolve'
  | 'delete-claim'
  | 'delete-links'
  | 'export'
  | 'handoff';

/** Opens a claim form with this id already selected (card editor). */
export type ResearchBoardPanelInput = {
  board: Board;
  panel: ResearchBoardPanel;
  focusClaimId?: string | null;
  /** Preselects the contradiction link in the resolution form. */
  focusLinkId?: string | null;
  /** Card "Подтвердить"/"Оспорить": preselects the target claim and relation. */
  linkRelation?: 'supports' | 'contradicts';
  /** Sketch editor on a card: new wording typed in place. */
  draftText?: string;
};

/** Reads the fields of a (closed) popover form before it is removed. */
export function readOpenFormFields(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const form = document.querySelector<HTMLElement>('[data-board-form]');
  if (!form) return {};
  const fields: Record<string, string> = {};
  form.querySelectorAll<HTMLElement>('[data-field]').forEach((field) => {
    const name = field.dataset.field;
    if (!name) return;
    if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) {
      fields[name] = field.value;
    } else if (field instanceof HTMLTextAreaElement) {
      fields[name] = field.value;
    }
  });
  return fields;
}

export function buildResearchBoardPanel(options: ResearchBoardPanelInput): UISchema {
  const { board, panel, focusClaimId, focusLinkId, linkRelation, draftText } = options;
  const contradicts = board.links.filter((link) => link.relation === 'contradicts');
  const preview = buildHandoffPreview(board);
  const nodes: Node[] = [];

  switch (panel) {
    case 'claim':
      nodes.push(addClaimForm());
      break;
    case 'claim-edit': {
      if (board.claims.length === 0) {
        nodes.push(textNode('На доске ещё нет утверждений.'));
        break;
      }
      const target = board.claims.find((claim) => claim.id === focusClaimId) ?? board.claims[0];
      nodes.push(
        textNode(`Утверждение ${target.id}${draftText ? ': правка с карточки' : ''}`),
        form('Сохранить утверждение', 'update_claim', [
          filter('Утверждение', 'claim_id', board.claims.map((item) => item.id), 'select_update_claim', target.id),
          input('Новая формулировка', 'claim_text', 'text', {
            value: draftText ?? target.text,
            required: true,
          }),
        ]),
      );
      break;
    }
    case 'source':
      nodes.push(addSourceForm());
      break;
    case 'evidence':
      if (board.sources.length === 0) {
        nodes.push(textNode('Сначала добавьте источник — доказательство привязывается к нему.'));
        break;
      }
      nodes.push(addEvidenceForm(board));
      break;
    case 'link':
      if (board.claims.length === 0) {
        nodes.push(textNode('Сначала добавьте утверждение.'));
        break;
      }
      nodes.push(addLinkForm(board, focusClaimId, linkRelation));
      break;
    case 'resolve':
      if (contradicts.length === 0) {
        nodes.push(textNode('На доске нет противоречий.'));
        break;
      }
      chunk(contradicts, 100).forEach((group, index, groups) => {
        nodes.push(
          resolutionForm(
            board,
            group,
            groups.length > 1 ? { index: index + 1, total: groups.length } : undefined,
            focusLinkId,
          ),
        );
      });
      break;
    case 'delete-claim':
      if (board.claims.length === 0) {
        nodes.push(textNode('На доске ещё нет утверждений.'));
        break;
      }
      nodes.push(deleteClaimForm(board));
      break;
    case 'delete-links':
      if (board.links.length === 0) {
        nodes.push(textNode('На доске нет связей.'));
        break;
      }
      nodes.push(bulkDeleteLinksForm(board));
      break;
    case 'export':
      nodes.push(exportForm());
      break;
    case 'handoff':
      nodes.push(handoffForm(preview));
      break;
    default:
      break;
  }

  return { schema_version: '1.0', app_id: 'research-board', nodes };
}

/**
 * Builds the complete Research Board schema from the local board state.
 * Kept for contexts that need every form at once (tests, dead-code safety).
 */
export function buildResearchBoardSchema(inputModel: ResearchBoardSchemaInput): UISchema {
  const { board, filter: boardFilter } = inputModel;
  const assessment = assessBoard(board);
  const summary = boardSummary(board);
  const preview = buildHandoffPreview(board);
  const visibleClaims = filterClaims(assessment, boardFilter);
  const contradictionLinks = board.links.filter((link) => link.relation === 'contradicts');

  const nodes: Node[] = [
    headerCard(board, inputModel, summary, assessment.unresolved_contradictions),
    claimsCard(visibleClaims, board, boardFilter),
    sourcesCard(board),
    addClaimForm(),
    addSourceForm(),
  ];

  if (board.claims.length > 0) nodes.push(updateClaimForm(board));
  if (board.sources.length > 0) nodes.push(addEvidenceForm(board));
  if (board.claims.length > 0) nodes.push(addLinkForm(board));
  if (contradictionLinks.length > 0) {
    const groups = chunk(contradictionLinks, 100);
    groups.forEach((group, index) => {
      nodes.push(
        resolutionForm(
          board,
          group,
          groups.length > 1 ? { index: index + 1, total: groups.length } : undefined,
        ),
      );
    });
  }
  if (board.claims.length > 0) nodes.push(deleteClaimForm(board));
  if (board.links.length > 0) nodes.push(bulkDeleteLinksForm(board));
  nodes.push(exportForm(), handoffForm(preview));

  return {
    schema_version: '1.0',
    app_id: 'research-board',
    nodes,
  };
}
