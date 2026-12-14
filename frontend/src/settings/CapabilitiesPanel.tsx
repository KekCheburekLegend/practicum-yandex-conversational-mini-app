import { capabilityGroups, type CapabilityStatus } from './capabilities';
import styles from '../App.module.css';

const STATUS_LABEL: Record<CapabilityStatus, string> = {
  available: 'Готово',
  partial: 'Частично',
  missing: 'Не реализовано',
};

/**
 * Read-only overview of backend capabilities versus what the UI exposes.
 * Lives inside the settings modal so product gaps are a click away, not a
 * hidden assumption.
 */
export function CapabilitiesPanel() {
  const all = capabilityGroups.flatMap((group) => group.items);
  const counts: Record<CapabilityStatus, number> = {
    available: all.filter((item) => item.status === 'available').length,
    partial: all.filter((item) => item.status === 'partial').length,
    missing: all.filter((item) => item.status === 'missing').length,
  };

  return (
    <div className={styles.capabilities}>
      <div className={styles.capabilitySummary} aria-label="Сводка возможностей">
        {(['available', 'partial', 'missing'] as const).map((status) => (
          <span key={status} className={styles.capabilityStat} data-status={status}>
            <strong>{counts[status]}</strong>
            {STATUS_LABEL[status]}
          </span>
        ))}
      </div>

      {capabilityGroups.map((group) => (
        <fieldset key={group.id} className={styles.capabilityGroup}>
          <legend>{group.title}</legend>
          <ul className={styles.capabilityList}>
            {group.items.map((item) => (
              <li key={item.label} className={styles.capabilityItem} data-status={item.status}>
                <div className={styles.capabilityHead}>
                  <span className={styles.capabilityLabel}>{item.label}</span>
                  <span className={styles.capabilityBadge} data-status={item.status}>
                    {STATUS_LABEL[item.status]}
                  </span>
                </div>
                <code className={styles.capabilityEndpoint}>{item.endpoint}</code>
                <p className={styles.capabilityNote}>{item.note}</p>
              </li>
            ))}
          </ul>
        </fieldset>
      ))}
    </div>
  );
}
