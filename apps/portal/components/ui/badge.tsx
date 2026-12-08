const tone: Record<string, string> = {
  ACTIVE: 'bg-indigo-100 text-indigo-800',
  FINISHED: 'bg-slate-200 text-slate-800',
  UPLOADED: 'bg-slate-200 text-slate-800',
  VALIDATING: 'bg-amber-100 text-amber-900',
  PENDING_APPROVAL: 'bg-amber-100 text-amber-900',
  EXECUTING: 'bg-indigo-100 text-indigo-800',
  COMPLETED: 'bg-green-100 text-green-900',
  CANCELLED: 'bg-slate-200 text-slate-800',
  FAILED: 'bg-red-100 text-red-900',
  REJECTED: 'bg-red-100 text-red-900',
  PASS: 'bg-green-100 text-green-900',
  FAIL: 'bg-red-100 text-red-900',
  PENDING: 'bg-slate-200 text-slate-800',
};

const label: Record<string, string> = { PASS: '✓ Cumple', FAIL: '✗ No cumple', PENDING: '… Pendiente' };

export function Badge({ value }: { value: string }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${tone[value] ?? 'bg-slate-200 text-slate-800'}`}>
      {label[value] ?? value}
    </span>
  );
}
