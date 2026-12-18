import { CTO_CATEGORY_META, type CtoWorkstreamDto } from '../types/cto';

interface ProgressSlice {
  key: 'done' | 'approved' | 'pending' | 'rejected' | 'unassigned';
  label: string;
  count: number;
  color: string;
  dotClass: string;
}

const RADIUS = 38;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * Accessible SVG donut/pie chart recording team progress across all 7 CTO workstreams.
 */
export function WorkstreamProgressChart({
  workstreams,
}: {
  workstreams: readonly CtoWorkstreamDto[];
}) {
  const totalSections = CTO_CATEGORY_META.length;

  let doneCount = 0;
  let approvedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;

  for (const ws of workstreams) {
    if (ws.status === 'done') doneCount += 1;
    else if (ws.status === 'approved') approvedCount += 1;
    else if (ws.status === 'rejected') rejectedCount += 1;
    else pendingCount += 1;
  }

  const assignedTotal = doneCount + approvedCount + pendingCount + rejectedCount;
  const unassignedCount = Math.max(0, totalSections - assignedTotal);

  const slices: ProgressSlice[] = [
    {
      key: 'done',
      label: 'Done',
      count: doneCount,
      color: '#10b981',
      dotClass: 'bg-emerald-500',
    },
    {
      key: 'approved',
      label: 'Approved',
      count: approvedCount,
      color: '#4f46e5',
      dotClass: 'bg-indigo-600',
    },
    {
      key: 'pending',
      label: 'Pending review',
      count: pendingCount,
      color: '#f59e0b',
      dotClass: 'bg-amber-500',
    },
    {
      key: 'rejected',
      label: 'Rejected',
      count: rejectedCount,
      color: '#ef4444',
      dotClass: 'bg-red-500',
    },
    {
      key: 'unassigned',
      label: 'Not assigned',
      count: unassignedCount,
      color: '#cbd5e1',
      dotClass: 'bg-slate-300',
    },
  ];

  const completionPct = Math.round((doneCount / totalSections) * 100);

  let cumulativeFraction = 0;
  const renderedSlices = slices
    .filter((slice) => slice.count > 0)
    .map((slice) => {
      const fraction = slice.count / totalSections;
      const strokeLength = fraction * CIRCUMFERENCE;
      const offset = -cumulativeFraction * CIRCUMFERENCE;
      cumulativeFraction += fraction;
      return { ...slice, strokeLength, offset };
    });

  return (
    <div
      className="flex flex-col items-center gap-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:flex-row"
      aria-label={`Team progress pie chart: ${String(completionPct)}% done (${String(doneCount)} of ${String(totalSections)} sections)`}
    >
      <div className="relative h-28 w-28 shrink-0">
        <svg
          viewBox="0 0 100 100"
          role="img"
          aria-label={`Pie chart showing ${String(doneCount)} done, ${String(approvedCount)} approved, ${String(pendingCount)} pending, ${String(rejectedCount)} rejected, and ${String(unassignedCount)} unassigned out of ${String(totalSections)} sections`}
          className="h-full w-full -rotate-90"
        >
          <circle cx="50" cy="50" r={RADIUS} fill="transparent" stroke="#e2e8f0" strokeWidth="16" />
          {renderedSlices.map((slice) => (
            <circle
              key={slice.key}
              cx="50"
              cy="50"
              r={RADIUS}
              fill="transparent"
              stroke={slice.color}
              strokeWidth="16"
              strokeDasharray={`${String(slice.strokeLength)} ${String(CIRCUMFERENCE)}`}
              strokeDashoffset={slice.offset}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-lg font-bold leading-none text-slate-900">{completionPct}%</span>
          <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Done
          </span>
        </div>
      </div>

      <div className="w-full flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">Team Progress</h3>
          <span className="text-xs font-medium text-slate-600">
            {doneCount} / {totalSections} sections completed
          </span>
        </div>

        <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
          {slices.map((slice) => (
            <li key={slice.key} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700">
                <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${slice.dotClass}`} />
                {slice.label}
              </span>
              <span className="font-semibold text-slate-900">{slice.count}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
