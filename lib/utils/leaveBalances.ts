import type { LeaveRangeLike } from './leaveWorkdays.ts';
import { leaveRangeBounds } from './leaveWorkdays.ts';

export type LeaveBalanceType = 'annual' | 'casual' | 'sick';

export interface LeaveBalanceProfile {
  annual_leave_allowance?: number | null;
  casual_leave_allowance?: number | null;
  sick_leave_allowance?: number | null;
}

const APPROVED_STATUSES = new Set(['approved', 'active']);
const RESERVED_STATUSES = new Set(['pending', 'approved', 'active']);

export function configuredLeaveAllowance(
  profile: LeaveBalanceProfile,
  leaveType: LeaveBalanceType,
  holidayWorkCount = 0
): number | null {
  const raw =
    leaveType === 'casual'
      ? profile.casual_leave_allowance
      : leaveType === 'sick'
        ? profile.sick_leave_allowance
        : profile.annual_leave_allowance;

  if (raw === null || raw === undefined || Number.isNaN(Number(raw))) {
    return null;
  }

  const base = Math.max(0, Number(raw));
  return leaveType === 'annual' ? base + Math.max(0, holidayWorkCount) : base;
}

function leaveDays(row: LeaveRangeLike): number {
  if (typeof row.days_count === 'number' && row.days_count > 0) return row.days_count;
  const bounds = leaveRangeBounds(row);
  if (!bounds) return 1;
  return 1;
}

export function consumedLeaveDays(
  records: LeaveRangeLike[],
  leaveType: LeaveBalanceType,
  statuses: Set<string> = APPROVED_STATUSES
): number {
  return records.reduce((sum, row) => {
    if ((row.type || 'leave') !== 'leave') return sum;
    if (!statuses.has(String(row.status || '').toLowerCase())) return sum;
    const sub = (row.leave_sub_type || 'annual') as string;
    if (sub !== leaveType) return sum;
    return sum + leaveDays(row);
  }, 0);
}

export function remainingLeaveDays(params: {
  profile: LeaveBalanceProfile;
  records: LeaveRangeLike[];
  leaveType: LeaveBalanceType;
  holidayWorkCount?: number;
  includePending?: boolean;
}): number | null {
  const allowance = configuredLeaveAllowance(
    params.profile,
    params.leaveType,
    params.holidayWorkCount || 0
  );
  if (allowance === null) return null;
  const used = consumedLeaveDays(
    params.records,
    params.leaveType,
    params.includePending ? RESERVED_STATUSES : APPROVED_STATUSES
  );
  return Math.max(0, allowance - used);
}

export function canRequestLeaveDays(params: {
  profile: LeaveBalanceProfile;
  records: LeaveRangeLike[];
  leaveType: string | null | undefined;
  requestedDays: number;
  holidayWorkCount?: number;
}): { allowed: boolean; remaining: number | null; reason?: 'unconfigured' | 'exceeds' } {
  const sub = params.leaveType || 'annual';
  if (sub === 'unpaid' || (sub !== 'annual' && sub !== 'casual' && sub !== 'sick')) {
    return { allowed: true, remaining: null, reason: 'unconfigured' };
  }

  const remaining = remainingLeaveDays({
    profile: params.profile,
    records: params.records,
    leaveType: sub,
    holidayWorkCount: params.holidayWorkCount,
    includePending: true,
  });

  if (remaining === null) {
    return { allowed: true, remaining: null, reason: 'unconfigured' };
  }
  if (params.requestedDays > remaining) {
    return { allowed: false, remaining, reason: 'exceeds' };
  }
  return { allowed: true, remaining };
}

export function applyLeaveBalanceDelta(params: {
  remaining: number | null;
  daysCount: number;
  direction: 'deduct' | 'restore';
}): number | null {
  if (params.remaining === null) return null;
  if (params.direction === 'deduct') {
    return Math.max(0, params.remaining - params.daysCount);
  }
  return params.remaining + params.daysCount;
}
