export const DEFAULT_TENANT_WORK_DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
] as const;

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface LeaveRangeLike {
  date?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  days_count?: number | null;
  type?: string | null;
  status?: string | null;
  leave_sub_type?: string | null;
}

export function normalizeIsoDate(value?: string | null): string | null {
  if (!value) return null;
  return value.slice(0, 10);
}

export function leaveRangeBounds(row: LeaveRangeLike): { start: string; end: string } | null {
  const start = normalizeIsoDate(row.start_date) || normalizeIsoDate(row.date);
  if (!start) return null;
  const end = normalizeIsoDate(row.end_date) || start;
  return { start, end: end < start ? start : end };
}

export function eachIsoDate(startStr: string, endStr: string): string[] {
  const dates: string[] = [];
  const [sy, sm, sd] = startStr.split('-').map(Number);
  const [ey, em, ed] = endStr.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const stop = new Date(ey, em - 1, ed);
  while (cursor <= stop) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

export function resolveTenantWorkDays(workDays?: string[] | null): string[] {
  if (Array.isArray(workDays) && workDays.length > 0) return workDays;
  return [...DEFAULT_TENANT_WORK_DAYS];
}

export function isWeekendOrOffDay(dateIso: string, workDays?: string[] | null): boolean {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dayName = DAY_NAMES[new Date(y, m - 1, d).getDay()];
  return !resolveTenantWorkDays(workDays).includes(dayName);
}

export function listLeaveWorkdays(params: {
  startDate: string;
  endDate: string;
  workDays?: string[] | null;
  holidayDates?: Iterable<string> | null;
}): string[] {
  const holidays = new Set(
    [...(params.holidayDates || [])].map((d) => d.slice(0, 10)).filter(Boolean)
  );
  const workDays = resolveTenantWorkDays(params.workDays);
  return eachIsoDate(params.startDate, params.endDate).filter((dateIso) => {
    if (holidays.has(dateIso)) return false;
    return !isWeekendOrOffDay(dateIso, workDays);
  });
}

export function countLeaveWorkdays(params: {
  startDate: string;
  endDate: string;
  workDays?: string[] | null;
  holidayDates?: Iterable<string> | null;
}): number {
  return listLeaveWorkdays(params).length;
}

export function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string
): boolean {
  return aStart <= bEnd && aEnd >= bStart;
}

const OPEN_LEAVE_STATUSES = new Set(['pending', 'approved', 'active']);

export function findOverlappingLeave(
  candidate: LeaveRangeLike,
  existing: LeaveRangeLike[],
  options?: { ignoreId?: string | null }
): LeaveRangeLike | null {
  const candidateBounds = leaveRangeBounds(candidate);
  if (!candidateBounds) return null;
  const candidateType = candidate.type || 'leave';

  for (const row of existing) {
    if (options?.ignoreId && (row as { id?: string }).id === options.ignoreId) continue;
    if ((row.type || 'leave') !== candidateType) continue;
    if (!OPEN_LEAVE_STATUSES.has(String(row.status || '').toLowerCase())) continue;
    const bounds = leaveRangeBounds(row);
    if (!bounds) continue;
    if (rangesOverlap(candidateBounds.start, candidateBounds.end, bounds.start, bounds.end)) {
      return row;
    }
  }
  return null;
}

export function expandLeaveDatesInRange(
  row: LeaveRangeLike,
  startStr: string,
  endStr: string
): string[] {
  const bounds = leaveRangeBounds(row);
  if (!bounds) return [];
  const from = bounds.start > startStr ? bounds.start : startStr;
  const to = bounds.end < endStr ? bounds.end : endStr;
  if (to < from) return [];
  return eachIsoDate(from, to);
}
