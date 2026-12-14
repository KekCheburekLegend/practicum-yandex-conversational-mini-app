import { useState } from 'react';
import styles from './JsonTree.module.css';

const MAX_DEPTH = 6;
const MAX_CHILDREN = 40;

function kindOf(value: unknown): 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value === 'object' ? 'object' : typeof value as 'string' | 'number' | 'boolean';
}

function preview(value: unknown): string {
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    return `{ ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''} }`;
  }
  const text = JSON.stringify(value);
  return text && text.length > 60 ? `${text.slice(0, 58)}…` : text ?? 'null';
}

function Leaf({ name, value }: { name: string; value: unknown }) {
  const kind = kindOf(value);
  return (
    <div className={styles.row}>
      <span className={styles.key}>{name}</span>
      <span className={styles.colon}>:</span>
      <span className={`${styles.value} ${styles[kind]}`}>{preview(value)}</span>
    </div>
  );
}

function Branch({
  name,
  value,
  depth,
}: {
  name: string;
  value: Record<string, unknown> | unknown[];
  depth: number;
}) {
  const [open, setOpen] = useState(depth < 2);
  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value);
  if (depth >= MAX_DEPTH) return <Leaf name={name} value={value} />;

  return (
    <details className={styles.branch} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={styles.summary}>
        <span className={styles.key}>{name}</span>
        <span className={styles.badge}>{preview(value)}</span>
      </summary>
      <div className={styles.children}>
        {entries.slice(0, MAX_CHILDREN).map(([key, child]) => {
          const childKind = kindOf(child);
          return childKind === 'object' || childKind === 'array'
            ? <Branch key={key} name={key} value={child as Record<string, unknown> | unknown[]} depth={depth + 1} />
            : <Leaf key={key} name={key} value={child} />;
        })}
        {entries.length > MAX_CHILDREN && (
          <p className={styles.more}>… ещё {entries.length - MAX_CHILDREN} полей</p>
        )}
      </div>
    </details>
  );
}

export function JsonTree({ value, name = 'root' }: { value: unknown; name?: string }) {
  const kind = kindOf(value);
  if (kind === 'object' || kind === 'array') {
    return <Branch name={name} value={value as Record<string, unknown> | unknown[]} depth={0} />;
  }
  return <div className={styles.tree}><Leaf name={name} value={value} /></div>;
}
