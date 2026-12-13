import { useId, useMemo, useState, type DragEvent } from 'react';
import {
  filterClaims,
  type Board,
  type BoardAssessment,
  type BoardFilter,
  type BoardLink,
  type ClaimAssessment,
  type ClaimStatus,
} from '../../engines/researchBoard';
import { resolutionForLink } from './board';
import styles from './board-canvas.module.css';

type Props = {
  board: Board;
  assessment: BoardAssessment;
  filter: BoardFilter;
  mode: 'kanban' | 'graph';
  /** Filter chips in the canvas header; absent in read-only contexts. */
  onFilter?: (filter: BoardFilter) => void;
};

const FILTER_CHIPS: BoardFilter[] = [
  'Все',
  'Без подтверждения',
  'С противоречиями',
  'Без источников',
];

/** Compact header line: title on the left, canvas-wide stats above the board. */
function CanvasHeader({ board, assessment }: Pick<Props, 'board' | 'assessment'>) {
  return (
    <header className={styles.canvasHeader}>
      <div className={styles.headerTitles}>
        <span className={styles.eyebrow}>Research Board</span>
        <h2>{board.title}</h2>
      </div>
      <dl className={styles.headerStats}>
        <div><dt>claims</dt><dd>{board.claims.length}</dd></div>
        <div><dt>sources</dt><dd>{board.sources.length}</dd></div>
        <div><dt>verified</dt><dd data-tone="success">{assessment.confirmed_claims.length}</dd></div>
        <div>
          <dt>conflicts</dt>
          <dd data-tone={assessment.open_contradiction_count > 0 ? 'danger' : undefined}>
            {assessment.open_contradiction_count}
          </dd>
        </div>
      </dl>
    </header>
  );
}

function FilterChips({ value, onChange }: { value: BoardFilter; onChange: (filter: BoardFilter) => void }) {
  return (
    <div className={styles.filterChips} role="group" aria-label="Фильтр утверждений">
      {FILTER_CHIPS.map((chip) => (
        <button
          key={chip}
          type="button"
          aria-pressed={chip === value}
          onClick={() => onChange(chip)}
        >
          {chip}
        </button>
      ))}
    </div>
  );
}

const STATUS_META: Record<ClaimStatus, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  supported: { label: 'подтверждено', tone: 'success' },
  unsupported: { label: 'без подтверждения', tone: 'warning' },
  disputed: { label: 'есть противоречие', tone: 'danger' },
};

function isHttp(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function sourceTitle(board: Board, evidenceId: string): string {
  const evidence = board.evidence.find((item) => item.id === evidenceId);
  if (!evidence) return evidenceId;
  const source = board.sources.find((item) => item.id === evidence.source_id);
  return source?.title ?? evidence.excerpt.slice(0, 46);
}

function contradictionOther(
  board: Board,
  link: BoardLink,
  claimId: string,
): string {
  const otherId = link.from_type === 'claim' && link.from_id === claimId
    ? link.to_claim_id
    : link.from_id;
  const other = board.claims.find((claim) => claim.id === otherId);
  if (other) return other.text;
  const evidence = board.evidence.find((item) => item.id === otherId);
  return evidence?.excerpt ?? otherId;
}

function TrustBadge({ status }: { status: ClaimStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={styles.trust} data-tone={meta.tone}>
      <i />
      {meta.label}
    </span>
  );
}

function ClaimCard({ item, board }: { item: ClaimAssessment; board: Board }) {
  const conflictId = useId();
  const supportLinks = item.evidence_links.filter((link) => link.relation === 'supports');
  const openConflicts = item.contradictions.filter((link) => {
    const resolution = resolutionForLink(board, link.id);
    return resolution?.status !== 'resolved';
  });

  return (
    <article className={styles.claimCard} data-status={item.status}>
      <header className={styles.claimHeader}>
        <span className={styles.claimId}>{item.claim.id}</span>
        <TrustBadge status={item.status} />
      </header>
      <p className={styles.claimText}>{item.claim.text}</p>

      <div className={styles.claimMeta}>
        <span>
          evidence <b>{item.evidence_links.length}</b>
        </span>
        <span>
          conflicts <b data-tone={openConflicts.length > 0 ? 'danger' : undefined}>
            {item.contradictions.length}
          </b>
        </span>
        <span>
          support <b>{item.support_ids.length}</b>
        </span>
      </div>

      {item.evidence_links.length === 0 && (
        <p className={styles.noSource}>Нет источника</p>
      )}

      {supportLinks.length > 0 && (
        <ul className={styles.evidenceList}>
          {supportLinks.slice(0, 3).map((link) => {
            const evidence = board.evidence.find((entry) => entry.id === link.from_id);
            if (!evidence) return null;
            const source = board.sources.find((entry) => entry.id === evidence.source_id);
            return (
              <li key={link.id}>
                <span className={styles.evidenceMark} data-tone="support" />
                {source && isHttp(source.url) ? (
                  <a href={source.url} target="_blank" rel="noreferrer noopener">
                    {source.title}
                  </a>
                ) : (
                  <span>{sourceTitle(board, evidence.id)}</span>
                )}
                <span className={styles.evidenceExcerpt}>{evidence.excerpt}</span>
              </li>
            );
          })}
        </ul>
      )}

      {item.contradictions.length > 0 && (
        <div className={styles.conflictControl}>
          <button
            type="button"
            aria-label={`Открыть конфликты утверждения ${item.claim.id}`}
            aria-controls={conflictId}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const height = Math.max(120, Math.min(320, window.innerHeight - 24));
              const panel = document.getElementById(conflictId);
              if (!panel) return;
              panel.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 332))}px`;
              panel.style.top = `${Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - height - 12))}px`;
              panel.style.maxHeight = `${height}px`;
              panel.togglePopover();
            }}
          >
            Конфликты <b>{item.contradictions.length}</b>
            {openConflicts.length > 0 && (
              <span className={styles.openCount}>{openConflicts.length} откр.</span>
            )}
          </button>
          <div
            id={conflictId}
            popover="auto"
            className={styles.conflictPopover}
            role="region"
            aria-label={`Конфликты утверждения ${item.claim.id}`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') event.currentTarget.hidePopover();
            }}
          >
            <strong>Конфликты · {item.claim.id}</strong>
            <ul>
            {item.contradictions.map((link) => {
              const resolution = resolutionForLink(board, link.id);
              const resolved = resolution?.status === 'resolved';
              return (
                <li key={link.id} data-resolved={resolved ? 'true' : 'false'}>
                  <span className={styles.conflictLink}>{link.id}</span>
                  <span className={styles.conflictText}>
                    {contradictionOther(board, link, item.claim.id)}
                  </span>
                  <span className={styles.conflictState}>
                    {resolved
                      ? `решено — ${resolution.note ?? 'без примечания'}`
                      : 'открыто'}
                  </span>
                </li>
              );
            })}
            </ul>
          </div>
        </div>
      )}
    </article>
  );
}

function Kanban({ board, assessment, filter, onFilter }: Omit<Props, 'mode'>) {
  const visible = useMemo(() => filterClaims(assessment, filter), [assessment, filter]);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<ClaimStatus | null>(null);
  const columns: { status: ClaimStatus; title: string }[] = [
    { status: 'supported', title: 'Подтверждено' },
    { status: 'unsupported', title: 'Без источника' },
    { status: 'disputed', title: 'Спорно' },
  ];

  /** Native HTML5 drag across columns: the card follows the pointer and the
      target column highlights, matching the timeline's row dragging. */
  const dnd = (claimId: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData('text/plain', claimId);
      event.dataTransfer.effectAllowed = 'move';
      setDraggedId(claimId);
    },
    onDragEnd: () => {
      setDraggedId(null);
      setDropColumn(null);
    },
    'data-dragged': draggedId === claimId ? 'true' : undefined,
  });

  return (
    <section className={styles.canvas} aria-label="Доска утверждений">
      <CanvasHeader board={board} assessment={assessment} />
      {onFilter && <FilterChips value={filter} onChange={onFilter} />}

      {visible.length === 0 ? (
        <p className={styles.empty}>Нет утверждений для фильтра «{filter}».</p>
      ) : (
        <div className={styles.kanban}>
          {columns.map((column) => {
            const items = visible.filter((item) => item.status === column.status);
            return (
              <div
                key={column.status}
                className={styles.column}
                data-drop={dropColumn === column.status ? 'true' : undefined}
                onDragOver={(event) => {
                  if (!draggedId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDropColumn(column.status);
                }}
                onDragLeave={() => setDropColumn((current) => (
                  current === column.status ? null : current
                ))}
                onDrop={(event) => {
                  event.preventDefault();
                  setDraggedId(null);
                  setDropColumn(null);
                }}
              >
                <header className={styles.columnHeader}>
                  <span className={styles.columnTitle}>{column.title}</span>
                  <span className={styles.columnCount}>{items.length}</span>
                </header>
                <div className={styles.columnBody}>
                  {items.map((item) => (
                    <div key={item.claim.id} {...dnd(item.claim.id)}>
                      <ClaimCard item={item} board={board} />
                    </div>
                  ))}
                  {items.length === 0 && (
                    <p className={styles.columnEmpty}>Пусто</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Graph({ board, assessment, filter }: Omit<Props, 'mode'>) {
  const visibleClaims = useMemo(
    () => new Set(filterClaims(assessment, filter).map((item) => item.claim.id)),
    [assessment, filter],
  );
  const claims = board.claims.filter((claim) => visibleClaims.has(claim.id));
  const evidenceBySource = useMemo(() => {
    const map = new Map<string, typeof board.evidence>();
    for (const evidence of board.evidence) {
      map.set(evidence.source_id, [...(map.get(evidence.source_id) ?? []), evidence]);
    }
    return map;
  }, [board.evidence]);

  const sourcePositions = useMemo(
    () => new Map(board.sources.map((source, index) => [source.id, 18 + index * 66])),
    [board.sources],
  );
  const claimPositions = useMemo(
    () => new Map(board.claims.filter((claim) => visibleClaims.has(claim.id))
      .map((claim, index) => [claim.id, 26 + index * 84])),
    [board.claims, visibleClaims],
  );
  const height = Math.max(
    220,
    26 + Math.max(claims.length, board.sources.length) * 84,
  );
  const width = 640;
  const claimX = 392;
  const sourceX = 16;

  const claimEdges = board.links.filter(
    (link) => link.relation === 'contradicts' && link.from_type === 'claim',
  );

  return (
    <section className={styles.canvas} aria-label="Граф доски">
      <header className={styles.canvasHeader}>
        <div>
          <span className={styles.eyebrow}>Research Board</span>
          <h2>{board.title}</h2>
        </div>
      </header>

      <div className={styles.graphViewport}>
        <div className={styles.graph} style={{ width, height }}>
          <svg width={width} height={height} className={styles.graphEdges} aria-hidden="true">
            <defs>
              <marker id="board-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" fill="currentColor" />
              </marker>
            </defs>
            {board.links.map((link) => {
              const claimY = claimPositions.get(link.to_claim_id);
              if (claimY === undefined) return null;
              if (link.from_type === 'evidence') {
                const evidence = board.evidence.find((item) => item.id === link.from_id);
                if (!evidence) return null;
                const y = sourcePositions.get(evidence.source_id);
                if (y === undefined) return null;
                return (
                  <path
                    key={link.id}
                    d={`M${sourceX + 168} ${y + 18} C300 ${y + 18}, 300 ${claimY + 22}, ${claimX - 2} ${claimY + 22}`}
                    data-tone={link.relation === 'supports' ? 'support' : 'contradict'}
                    markerEnd="url(#board-arrow)"
                  />
                );
              }
              return null;
            })}
            {claimEdges.map((link) => {
              const fromY = claimPositions.get(link.from_id);
              const toY = claimPositions.get(link.to_claim_id);
              if (fromY === undefined || toY === undefined) return null;
              const side = fromY < toY ? -1 : 1;
              return (
                <path
                  key={link.id}
                  className={styles.contradictionEdge}
                  d={`M${claimX} ${fromY + 22} C${claimX + 70 * side} ${fromY + 22}, ${claimX + 70 * side} ${toY + 22}, ${claimX} ${toY + 22}`}
                  data-tone="contradict"
                />
              );
            })}
          </svg>

          {board.sources.map((source) => {
            const y = sourcePositions.get(source.id) ?? 0;
            const evidence = evidenceBySource.get(source.id) ?? [];
            return (
              <div key={source.id} className={styles.graphNode} data-kind="source" style={{ left: sourceX, top: y }}>
                <span className={styles.graphNodeId}>{source.id}</span>
                <span className={styles.graphNodeTitle}>{source.title}</span>
                <span className={styles.graphNodeMeta}>{evidence.length} evidence</span>
              </div>
            );
          })}

          {claims.map((claim) => {
            const y = claimPositions.get(claim.id) ?? 0;
            return (
              <div key={claim.id} className={styles.graphNode} data-kind="claim" style={{ left: claimX, top: y }}>
                <span className={styles.graphNodeId}>{claim.id}</span>
                <span className={styles.graphNodeTitle}>{claim.text}</span>
              </div>
            );
          })}
        </div>
      </div>

      <footer className={styles.graphLegend}>
        <span><i data-tone="support" /> support</span>
        <span><i data-tone="contradict" /> contradicts</span>
        <span className={styles.graphHint}>Источники слева · фильтр: {filter}</span>
      </footer>
    </section>
  );
}

export function BoardCanvas(props: Props) {
  return props.mode === 'graph'
    ? <Graph {...props} />
    : <Kanban {...props} />;
}
