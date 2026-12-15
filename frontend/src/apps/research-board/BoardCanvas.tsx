import { useId, useMemo, useRef, useState } from 'react';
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
import { canvasScaleOf, usePointerDrag } from '../usePointerDrag';
import { CanvasFullscreenButton } from '../CanvasFullscreenButton';
import { useFullscreen } from '../useFullscreen';

type Props = {
  board: Board;
  assessment: BoardAssessment;
  filter: BoardFilter;
  mode: 'kanban' | 'graph';
  /** Filter chips in the canvas header; absent in read-only contexts. */
  onFilter?: (filter: BoardFilter) => void;
  /** Click a claim text to edit it in place; absent in read-only contexts. */
  onEditClaim?: (claimId: string, text: string) => void;
  /** "В форме" on a card: opens the full claim form with this claim filled in. */
  onOpenClaimForm?: (claimId: string, text: string) => void;
  /** Card buttons: a new link that supports or contradicts this claim. */
  onLinkClaim?: (claimId: string, relation: 'supports' | 'contradicts') => void;
  /** "Решить" in the conflict popover: opens the resolution form for this link. */
  onResolveConflict?: (linkId: string) => void;
  /** Add buttons on the canvas: each opens the matching form. */
  onAdd?: (target: BoardAddTarget) => void;
};

/** A form the board can open from a canvas button. */
export type BoardAddTarget = 'claim' | 'source' | 'evidence' | 'link' | 'resolve';

function AddTools({ onAdd, canLink, canResolve, canEvidence }: {
  onAdd: (target: BoardAddTarget) => void;
  canLink: boolean;
  canResolve: boolean;
  canEvidence: boolean;
}) {
  return (
    <div className={styles.addTools} role="toolbar" aria-label="Добавить на доску">
      <button type="button" onClick={() => onAdd('claim')} title="Добавить утверждение">
        + Утверждение
      </button>
      <button type="button" onClick={() => onAdd('source')} title="Добавить источник">
        + Источник
      </button>
      <button
        type="button"
        onClick={() => onAdd('evidence')}
        disabled={!canEvidence}
        title={canEvidence ? 'Привязать доказательство к источнику' : 'Сначала добавьте источник'}
      >
        + Доказательство
      </button>
      <button
        type="button"
        onClick={() => onAdd('link')}
        disabled={!canLink}
        title={canLink ? 'Связать источник с утверждением' : 'Нужны утверждение и источник'}
      >
        + Связь
      </button>
      <button
        type="button"
        onClick={() => onAdd('resolve')}
        disabled={!canResolve}
        title={canResolve ? 'Отметить противоречие решённым' : 'Открытых противоречий нет'}
      >
        Решить спор
      </button>
    </div>
  );
}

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

function ClaimCard({
  item,
  board,
  onEdit,
  onOpenForm,
  onLink,
  onResolve,
}: {
  item: ClaimAssessment;
  board: Board;
  /** Typed text saves straight away through `update_claim`. */
  onEdit?: (claimId: string, text: string) => void;
  /** The full claim form, for more than the wording. */
  onOpenForm?: (claimId: string, text: string) => void;
  /** Change what the status is computed from: add a support/contradiction link. */
  onLink?: (claimId: string, relation: 'supports' | 'contradicts') => void;
  /** Close an open contradiction through the resolution form. */
  onResolve?: (linkId: string) => void;
}) {
  const conflictId = useId();
  const supportLinks = item.evidence_links.filter((link) => link.relation === 'supports');
  const openConflicts = item.contradictions.filter((link) => {
    const resolution = resolutionForLink(board, link.id);
    return resolution?.status !== 'resolved';
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.claim.text);

  function startEditing() {
    setDraft(item.claim.text);
    setEditing(true);
  }

  function save() {
    const next = draft.trim();
    if (!next || next === item.claim.text) {
      setEditing(false);
      return;
    }
    onEdit?.(item.claim.id, next);
    setEditing(false);
  }

  return (
    <article
      className={styles.claimCard}
      data-status={item.status}
      data-editing={editing ? 'true' : undefined}
    >
      <header className={styles.claimHeader}>
        <span className={styles.claimId}>{item.claim.id}</span>
        <TrustBadge status={item.status} />
        {onEdit && !editing && (
          <button
            type="button"
            className={styles.claimEdit}
            aria-label={`Открыть форму утверждения ${item.claim.id}`}
            title="Изменить утверждение в форме доски"
            onClick={(event) => {
              event.stopPropagation();
              onOpenForm?.(item.claim.id, item.claim.text);
            }}
          >
            В форме
          </button>
        )}
      </header>
      {editing ? (
        <div className={styles.claimEditor}>
          <textarea
            value={draft}
            rows={3}
            maxLength={4000}
            autoFocus
            aria-label={`Новый текст утверждения ${item.claim.id}`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setEditing(false);
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
            }}
          />
          <div className={styles.claimEditorActions}>
            <button type="button" onClick={() => setEditing(false)}>Отмена</button>
            <button
              type="button"
              className={styles.claimSave}
              disabled={!draft.trim()}
              onClick={save}
            >
              Сохранить
            </button>
          </div>
        </div>
      ) : onEdit ? (
        <button
          type="button"
          className={styles.claimText}
          title="Клик — редактировать текст"
          onClick={startEditing}
        >
          {item.claim.text}
        </button>
      ) : (
        <p className={styles.claimText}>{item.claim.text}</p>
      )}

      <div className={styles.claimMeta}>
        <span>
          доказательств <b>{item.evidence_links.length}</b>
        </span>
        <span>
          споров <b data-tone={openConflicts.length > 0 ? 'danger' : undefined}>
            {item.contradictions.length}
          </b>
        </span>
        <span>
          подтверждений <b>{item.support_ids.length}</b>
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
                  {!resolved && onResolve && (
                    <button
                      type="button"
                      className={styles.conflictResolve}
                      onClick={(event) => {
                        const popover = event.currentTarget.closest('[popover]');
                        if (popover instanceof HTMLElement) popover.hidePopover();
                        onResolve(link.id);
                      }}
                    >
                      Решить
                    </button>
                  )}
                </li>
              );
            })}
            </ul>
          </div>
        </div>
      )}
      {(onLink || (openConflicts.length > 0 && onResolve)) && (
        <div className={styles.claimActions}>
          {onLink && (
            <>
              <button
                type="button"
                disabled={board.evidence.length === 0}
                title={board.evidence.length === 0
                  ? 'Сначала добавьте доказательство'
                  : 'Связать доказательство с утверждением: статус станет «подтверждено»'}
                onClick={() => onLink(item.claim.id, 'supports')}
              >
                Подтвердить
              </button>
              <button
                type="button"
                disabled={board.evidence.length === 0}
                title={board.evidence.length === 0
                  ? 'Сначала добавьте доказательство'
                  : 'Связать противоречащее доказательство: статус станет «есть противоречие»'}
                onClick={() => onLink(item.claim.id, 'contradicts')}
              >
                Оспорить
              </button>
            </>
          )}
          {openConflicts.length > 0 && onResolve && (
            <button
              type="button"
              title="Открыть форму решения для первого открытого противоречия"
              onClick={() => onResolve(openConflicts[0].id)}
            >
              Снять спор
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function Kanban({
  board,
  assessment,
  filter,
  onFilter,
  onEditClaim,
  onOpenClaimForm,
  onLinkClaim,
  onResolveConflict,
  onAdd,
}: Omit<Props, 'mode'>) {
  const visible = useMemo(() => filterClaims(assessment, filter), [assessment, filter]);
  const columns: { status: ClaimStatus; title: string; hint: string }[] = [
    { status: 'supported', title: 'Подтверждено', hint: 'есть поддерживающее доказательство' },
    { status: 'unsupported', title: 'Без источника', hint: 'нет поддерживающих доказательств' },
    { status: 'disputed', title: 'Спорно', hint: 'есть открытое противоречие' },
  ];

  return (
    <section className={styles.canvas} aria-label="Доска утверждений">
      <CanvasHeader board={board} assessment={assessment} />
      {onAdd && (
        <AddTools
          onAdd={onAdd}
          canLink={board.claims.length > 0 && board.sources.length > 0}
          canResolve={board.links.some((link) => link.relation === 'contradicts')}
          canEvidence={board.sources.length > 0}
        />
      )}
      {onFilter && <FilterChips value={filter} onChange={onFilter} />}
      {onLinkClaim && (
        <p className={styles.statusHint}>
          Статус вычисляется из связей. «Подтвердить» и «Оспорить» открывают
          форму связи с этим утверждением, «Снять спор» — форму решения
          противоречия.
        </p>
      )}

      {visible.length === 0 ? (
        <p className={styles.empty}>
          {board.claims.length === 0
            ? 'Доска пуста — начните с утверждения или источника.'
            : `Нет утверждений для фильтра «${filter}».`}
        </p>
      ) : (
        <div className={styles.kanban}>
          {columns.map((column) => {
            const items = visible.filter((item) => item.status === column.status);
            return (
              <div key={column.status} className={styles.column}>
                <header className={styles.columnHeader}>
                  <span className={styles.columnTitles}>
                    <span className={styles.columnTitle}>{column.title}</span>
                    <span className={styles.columnHint}>{column.hint}</span>
                  </span>
                  <span className={styles.columnCount}>{items.length}</span>
                </header>
                <div className={styles.columnBody}>
                  {items.map((item) => (
                    <ClaimCard
                      key={item.claim.id}
                      item={item}
                      board={board}
                      onEdit={onEditClaim}
                      onOpenForm={onOpenClaimForm}
                      onLink={onLinkClaim}
                      onResolve={onResolveConflict}
                    />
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

function Graph({ board, assessment, filter, onAdd }: Omit<Props, 'mode' | 'onEditClaim' | 'onOpenClaimForm'>) {
  const { ref: canvasRef, isFullscreen, toggle: toggleFullscreen } = useFullscreen<HTMLElement>();
  const visibleClaims = useMemo(
    () => new Set(filterClaims(assessment, filter).map((item) => item.claim.id)),
    [assessment, filter],
  );
  const claims = board.claims.filter((claim) => visibleClaims.has(claim.id));
  const baseWidth = 820;
  const claimX = 392;
  const sourceX = 16;
  const evidenceBySource = useMemo(() => {
    const map = new Map<string, typeof board.evidence>();
    for (const evidence of board.evidence) {
      map.set(evidence.source_id, [...(map.get(evidence.source_id) ?? []), evidence]);
    }
    return map;
  }, [board.evidence]);

  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  /** Live offset of the node being dragged, so its edge stays attached. */
  const [dragPreview, setDragPreview] = useState<{ key: string; dx: number; dy: number } | null>(null);
  /** Applies the in-flight drag offset to a committed position. */
  const placed = (key: string, position: { x: number; y: number }) =>
    dragPreview?.key === key
      ? { x: position.x + dragPreview.dx, y: position.y + dragPreview.dy }
      : position;
  const sourcePositions = useMemo(
    () => new Map(board.sources.map((source, index) => [
      source.id,
      positions[`source:${source.id}`] ?? { x: sourceX, y: 18 + index * 66 },
    ])),
    [board.sources, positions, sourceX],
  );
  const claimPositions = useMemo(
    () => new Map(board.claims.filter((claim) => visibleClaims.has(claim.id))
      .map((claim, index) => [
        claim.id,
        positions[`claim:${claim.id}`] ?? { x: claimX, y: 26 + index * 84 },
      ])),
    [board.claims, visibleClaims, positions, claimX],
  );
  const baseHeight = Math.max(
    220,
    26 + Math.max(claims.length, board.sources.length) * 84,
  );
  // Size from the placed nodes (including the node being dragged) so an
  // outgoing arrowhead never falls outside the SVG and seems to vanish.
  const width = Math.max(
    baseWidth,
    ...[...sourcePositions.entries()].map(([id, position]) => placed(`source:${id}`, position).x + 190),
    ...[...claimPositions.entries()].map(([id, position]) => placed(`claim:${id}`, position).x + 248),
  );
  const height = Math.max(
    baseHeight,
    ...[...sourcePositions.entries()].map(([id, position]) => placed(`source:${id}`, position).y + 78),
    ...[...claimPositions.entries()].map(([id, position]) => placed(`claim:${id}`, position).y + 96),
  );
  const claimEdges = board.links.filter(
    (link) => link.relation === 'contradicts' && link.from_type === 'claim',
  );

  return (
    <section ref={canvasRef} className={styles.canvas} aria-label="Граф доски" popover="auto">
      <header className={styles.canvasHeader}>
        <div>
          <span className={styles.eyebrow}>Research Board</span>
          <h2>{board.title}</h2>
        </div>
        <CanvasFullscreenButton active={isFullscreen} onToggle={() => void toggleFullscreen()} />
      </header>

      {onAdd && (
        <AddTools
          onAdd={onAdd}
          canLink={board.claims.length > 0 && board.sources.length > 0}
          canResolve={board.links.some((link) => link.relation === 'contradicts')}
          canEvidence={board.sources.length > 0}
        />
      )}

      {board.claims.length === 0 && board.sources.length === 0 && (
        <p className={styles.empty}>
          Доска пуста — добавьте утверждение или источник кнопками выше.
        </p>
      )}

      <div className={styles.graphViewport}>
        <div className={styles.graph} style={{ width, height }}>
          <svg width={width} height={height} className={styles.graphEdges} aria-hidden="true">
            <defs>
              <marker id="board-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--border-strong, #353a3d)' }} />
              </marker>
              <marker id="board-arrow-support" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--success, #38b58a)' }} />
              </marker>
              <marker id="board-arrow-contradict" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 8 4 0 8Z" style={{ fill: 'var(--danger, #f05252)' }} />
              </marker>
            </defs>
            {board.links.map((link) => {
              const target = claimPositions.get(link.to_claim_id);
              if (!target) return null;
              const claimY = placed(`claim:${link.to_claim_id}`, target);
              if (link.from_type === 'evidence') {
                const evidence = board.evidence.find((item) => item.id === link.from_id);
                if (!evidence) return null;
                 const sourcePosition = sourcePositions.get(evidence.source_id);
                 if (!sourcePosition) return null;
                 const source = placed(`source:${evidence.source_id}`, sourcePosition);
                 const x1 = source.x + 170;
                 const y1 = source.y + 24;
                 const x2 = claimY.x - 2;
                 const y2 = claimY.y + 24;
                 const bend = Math.max(30, Math.abs(x2 - x1) / 2);
                 return (
                  <path
                    key={link.id}
                     d={`M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                    data-tone={link.relation === 'supports' ? 'support' : 'contradict'}
                    markerEnd={
                      link.relation === 'supports'
                        ? 'url(#board-arrow-support)'
                        : 'url(#board-arrow-contradict)'
                    }
                  />
                );
              }
              return null;
            })}
            {claimEdges.map((link) => {
               const fromRaw = claimPositions.get(link.from_id);
               const toRaw = claimPositions.get(link.to_claim_id);
               if (!fromRaw || !toRaw) return null;
               const from = placed(`claim:${link.from_id}`, fromRaw);
               const to = placed(`claim:${link.to_claim_id}`, toRaw);
               const side = from.y < to.y ? -1 : 1;
              return (
                <path
                  key={link.id}
                  className={styles.contradictionEdge}
                   d={`M${from.x} ${from.y + 22} C${from.x + 70 * side} ${from.y + 22}, ${to.x + 70 * side} ${to.y + 22}, ${to.x} ${to.y + 22}`}
                  data-tone="contradict"
                  markerEnd="url(#board-arrow-contradict)"
                />
              );
            })}
          </svg>

          {board.sources.map((source) => {
            const position = sourcePositions.get(source.id) ?? { x: sourceX, y: 0 };
            const evidence = evidenceBySource.get(source.id) ?? [];
            return (
              <BoardGraphNode
                key={source.id}
                id={source.id}
                kind="source"
                title={source.title}
                meta={`${evidence.length} док.`}
                left={sourcePositions.get(source.id)?.x ?? sourceX}
                top={position.y}
                onPreview={(delta) => setDragPreview(
                  delta ? { key: `source:${source.id}`, dx: delta.x, dy: delta.y } : null,
                )}
                onMove={(nextX, nextY) => setPositions((current) => ({
                  ...current,
                  [`source:${source.id}`]: { x: nextX, y: nextY },
                }))}
              />
            );
          })}

          {claims.map((claim) => {
            const position = claimPositions.get(claim.id) ?? { x: claimX, y: 0 };
            return (
              <BoardGraphNode
                key={claim.id}
                id={claim.id}
                kind="claim"
                title={claim.text}
                left={position.x}
                top={position.y}
                onPreview={(delta) => setDragPreview(
                  delta ? { key: `claim:${claim.id}`, dx: delta.x, dy: delta.y } : null,
                )}
                onMove={(nextX, nextY) => setPositions((current) => ({
                  ...current,
                  [`claim:${claim.id}`]: { x: nextX, y: nextY },
                }))}
              />
            );
          })}
        </div>
      </div>

      <footer className={styles.graphLegend}>
        <span><i data-tone="support" /> подтверждает</span>
        <span><i data-tone="contradict" /> противоречит</span>
        <span className={styles.graphHint}>
          Перетащите узлы · источники слева · фильтр: {filter}
        </span>
      </footer>
    </section>
  );
}

function BoardGraphNode({
  id,
  kind,
  title,
  meta,
  left,
  top,
  onMove,
  onPreview,
}: {
  id: string;
  kind: 'source' | 'claim';
  title: string;
  meta?: string;
  left: number;
  top: number;
  onMove: (x: number, y: number) => void;
  /** Reports the live drag offset so the graph can keep edges attached. */
  onPreview?: (delta: { x: number; y: number } | null) => void;
}) {
  const [delta, setDelta] = useState({ x: 0, y: 0 });
  const nodeRef = useRef<HTMLDivElement>(null);
  const drag = usePointerDrag({
    onStart: () => {
      setDelta({ x: 0, y: 0 });
      onPreview?.({ x: 0, y: 0 });
    },
    onMove: ({ dx, dy }) => {
      const scale = canvasScaleOf(nodeRef.current);
      const next = { x: dx / scale, y: dy / scale };
      setDelta(next);
      onPreview?.(next);
    },
    onEnd: ({ dx, dy }, dragged) => {
      onPreview?.(null);
      if (dragged) {
        const scale = canvasScaleOf(nodeRef.current);
        onMove(
          Math.max(0, Math.round((left + dx / scale) / 18) * 18),
          Math.max(0, Math.round((top + dy / scale) / 18) * 18),
        );
      }
      setDelta({ x: 0, y: 0 });
    },
  });
  return (
    <div
      ref={nodeRef}
      className={styles.graphNode}
      data-kind={kind}
      data-dragging={delta.x !== 0 || delta.y !== 0 ? 'true' : undefined}
      style={{ left: left + delta.x, top: top + delta.y }}
      title="Перетащите узел, чтобы изменить расположение"
      {...drag}
    >
      <span className={styles.graphNodeId}>{id}</span>
      <span className={styles.graphNodeTitle}>{title}</span>
      {meta && <span className={styles.graphNodeMeta}>{meta}</span>}
    </div>
  );
}

export function BoardCanvas(props: Props) {
  return props.mode === 'graph'
    ? <Graph {...props} />
    : <Kanban {...props} />;
}
