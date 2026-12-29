import { describeProgress, type SyncProgress } from "../../src/core/progress";

export function Progress({ value }: { value: SyncProgress }) {
  const label = describeProgress(value);
  return (
    <div className="sync-progress" role="status">
      <span>{label}</span>
      <progress aria-label={label} value={value.total ? value.completed : undefined} max={value.total || 1} />
      {value.path && <small translate="no" title={value.path} aria-live="off">{value.path}</small>}
    </div>
  );
}
