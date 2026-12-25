import type { ShiftRecord, TenantSettings, UserProfile } from '../types/database';
import {
  calculateShiftDurationMinutes,
  calculateShiftLatenessMinutes,
  getCairoDate,
} from './dateUtils.ts';

export const DEFAULT_WORK_DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
] as const;

export const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export type ShiftResolutionSource =
  | 'assignment'
  | 'custom_hours'
  | 'baseline_shift'
  | 'tenant_default';

export interface ShiftAssignmentLike {
  user_id: string;
  shift_id: string;
  assignment_date: string;
  source?: string | null;
}

export interface ShiftPeriod {
  start: string;
  end: string;
}

export interface EffectiveShiftSchedule {
  source: ShiftResolutionSource;
  shiftId: string | null;
  shiftName: string;
  startTime: string;
  endTime: string;
  isSplit: boolean;
  splitStart2: string | null;
  splitEnd2: string | null;
  breakMinutes: number;
  workDays: string[];
  periods: ShiftPeriod[];
  netDurationMinutes: number;
  nightShiftAllowance: number;
  isWorkDay: boolean;
  rosterWeek: 'A' | 'B' | null;
}

export interface ResolveEffectiveShiftInput {
  dateIso: string;
  user: Pick<
    UserProfile,
    | 'id'
    | 'shift_id'
    | 'shift'
    | 'custom_schedule_enabled'
    | 'custom_start_time'
    | 'custom_end_time'
    | 'custom_work_days'
  >;
  assignment?: ShiftAssignmentLike | null;
  shiftsById?: Map<string, ShiftRecord> | Record<string, ShiftRecord>;
  settings?: Pick<TenantSettings, 'work_start_time' | 'work_end_time' | 'work_days'> | null;
}

function lookupShift(
  shiftId: string | null | undefined,
  shiftsById?: Map<string, ShiftRecord> | Record<string, ShiftRecord>,
  fallback?: ShiftRecord | null
): ShiftRecord | null {
  if (!shiftId) return fallback ?? null;
  if (shiftsById instanceof Map) {
    return shiftsById.get(shiftId) ?? fallback ?? null;
  }
  if (shiftsById && shiftId in shiftsById) {
    return shiftsById[shiftId] ?? fallback ?? null;
  }
  if (fallback && fallback.id === shiftId) return fallback;
  return fallback ?? null;
}

export function parseIsoDateUtcNoon(dateIso: string): Date {
  const [y, m, d] = dateIso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
}

export function weekdayNameFromIso(dateIso: string): string {
  return DAY_NAMES[parseIsoDateUtcNoon(dateIso).getUTCDay()];
}

/**
 * ISO-like week index used for 2-week rotation.
 * Even ISO weeks are Week A (`work_days`); odd ISO weeks are Week B (`roster_week_b_days`).
 */
export function isoWeekNumber(dateIso: string): number {
  const date = parseIsoDateUtcNoon(dateIso);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

export function rotationalWeekForDate(dateIso: string): 'A' | 'B' {
  return isoWeekNumber(dateIso) % 2 === 0 ? 'A' : 'B';
}

export function workDaysForShiftOnDate(shift: ShiftRecord | null | undefined, dateIso: string): string[] {
  if (!shift) return [...DEFAULT_WORK_DAYS];
  if (shift.roster_type === 'rotational_2week') {
    const week = rotationalWeekForDate(dateIso);
    const weekDays = week === 'B' ? shift.roster_week_b_days : shift.work_days;
    if (weekDays && weekDays.length > 0) return weekDays;
  }
  if (shift.work_days && shift.work_days.length > 0) return shift.work_days;
  return [...DEFAULT_WORK_DAYS];
}

export function buildShiftPeriods(schedule: {
  startTime: string;
  endTime: string;
  isSplit?: boolean;
  splitStart2?: string | null;
  splitEnd2?: string | null;
}): ShiftPeriod[] {
  const periods: ShiftPeriod[] = [{ start: schedule.startTime, end: schedule.endTime }];
  if (schedule.isSplit && schedule.splitStart2 && schedule.splitEnd2) {
    periods.push({ start: schedule.splitStart2, end: schedule.splitEnd2 });
  }
  return periods;
}

function timeToMinutes(value: string): number {
  const [h, m] = (value || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function cairoMinutesOfDay(checkInIso: string): number {
  const cairo = getCairoDate(checkInIso);
  return cairo.getHours() * 60 + cairo.getMinutes();
}

/**
 * Pick the shift period a check-in belongs to so a second split-shift punch
 * is evaluated against period 2 rather than period 1.
 */
export function resolvePeriodForCheckIn(
  checkInIso: string,
  periods: ShiftPeriod[]
): ShiftPeriod {
  if (periods.length === 0) {
    return { start: '09:00', end: '17:00' };
  }
  if (periods.length === 1) return periods[0];

  const checkMins = cairoMinutesOfDay(checkInIso);
  let best = periods[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const period of periods) {
    const start = timeToMinutes(period.start);
    const end = timeToMinutes(period.end);
    const overnight = end < start;
    const inWindow = overnight
      ? checkMins >= start || checkMins <= end
      : checkMins >= start - 180 && checkMins <= end + 30;

    const distance = overnight
      ? Math.min(Math.abs(checkMins - start), Math.abs(checkMins + 1440 - start), Math.abs(checkMins - 1440 - start))
      : Math.abs(checkMins - start);

    const score = inWindow ? distance : distance + 500;
    if (score < bestScore) {
      bestScore = score;
      best = period;
    }
  }

  return best;
}

export function calculateEffectiveLatenessMinutes(
  checkInIso: string,
  schedule: Pick<EffectiveShiftSchedule, 'periods' | 'startTime' | 'endTime'>
): number {
  const period = resolvePeriodForCheckIn(checkInIso, schedule.periods);
  return calculateShiftLatenessMinutes(checkInIso, period.start, period.end);
}

export function calculateOvertimeMinutes(
  workedMinutes: number,
  netDurationMinutes: number
): number {
  return Math.max(0, workedMinutes - Math.max(0, netDurationMinutes));
}

function finalizeSchedule(
  partial: Omit<EffectiveShiftSchedule, 'periods' | 'netDurationMinutes' | 'isWorkDay'> & {
    dateIso: string;
  }
): EffectiveShiftSchedule {
  const periods = buildShiftPeriods(partial);
  const netDurationMinutes = calculateShiftDurationMinutes(
    partial.startTime,
    partial.endTime,
    partial.isSplit,
    partial.splitStart2,
    partial.splitEnd2,
    partial.breakMinutes
  );
  const dayName = weekdayNameFromIso(partial.dateIso);
  return {
    ...partial,
    periods,
    netDurationMinutes,
    isWorkDay: partial.workDays.includes(dayName),
  };
}

/**
 * Resolve an employee's effective shift and work schedule on a given date:
 * date override -> custom hours -> baseline shift (with 2-week rotation) -> tenant defaults.
 */
export function resolveEffectiveShift(input: ResolveEffectiveShiftInput): EffectiveShiftSchedule {
  const { dateIso, user, assignment, shiftsById, settings } = input;
  const dateKey = dateIso.slice(0, 10);

  if (assignment?.shift_id) {
    const assigned = lookupShift(assignment.shift_id, shiftsById, user.shift ?? null);
    if (assigned) {
      const workDays = workDaysForShiftOnDate(assigned, dateKey);
      return finalizeSchedule({
        dateIso: dateKey,
        source: 'assignment',
        shiftId: assigned.id,
        shiftName: assigned.name,
        startTime: assigned.start_time || '08:00',
        endTime: assigned.end_time || '16:00',
        isSplit: Boolean(assigned.is_split),
        splitStart2: assigned.split_start_time_2 ?? null,
        splitEnd2: assigned.split_end_time_2 ?? null,
        breakMinutes: Number(assigned.break_minutes || 0),
        workDays,
        nightShiftAllowance: Number(assigned.night_shift_allowance || 0),
        rosterWeek: assigned.roster_type === 'rotational_2week' ? rotationalWeekForDate(dateKey) : null,
      });
    }
  }

  if (user.custom_schedule_enabled && user.custom_start_time) {
    const workDays =
      user.custom_work_days && user.custom_work_days.length > 0
        ? user.custom_work_days
        : settings?.work_days && settings.work_days.length > 0
          ? settings.work_days
          : [...DEFAULT_WORK_DAYS];
    return finalizeSchedule({
      dateIso: dateKey,
      source: 'custom_hours',
      shiftId: user.shift_id ?? null,
      shiftName: 'Custom Hours',
      startTime: user.custom_start_time,
      endTime: user.custom_end_time || '17:00',
      isSplit: false,
      splitStart2: null,
      splitEnd2: null,
      breakMinutes: 0,
      workDays,
      nightShiftAllowance: Number(user.shift?.night_shift_allowance || 0),
      rosterWeek: null,
    });
  }

  const baseline = lookupShift(user.shift_id, shiftsById, user.shift ?? null);
  if (baseline) {
    const workDays = workDaysForShiftOnDate(baseline, dateKey);
    return finalizeSchedule({
      dateIso: dateKey,
      source: 'baseline_shift',
      shiftId: baseline.id,
      shiftName: baseline.name,
      startTime: baseline.start_time || '08:00',
      endTime: baseline.end_time || '16:00',
      isSplit: Boolean(baseline.is_split),
      splitStart2: baseline.split_start_time_2 ?? null,
      splitEnd2: baseline.split_end_time_2 ?? null,
      breakMinutes: Number(baseline.break_minutes || 0),
      workDays,
      nightShiftAllowance: Number(baseline.night_shift_allowance || 0),
      rosterWeek: baseline.roster_type === 'rotational_2week' ? rotationalWeekForDate(dateKey) : null,
    });
  }

  const workDays =
    settings?.work_days && settings.work_days.length > 0
      ? settings.work_days
      : [...DEFAULT_WORK_DAYS];
  return finalizeSchedule({
    dateIso: dateKey,
    source: 'tenant_default',
    shiftId: null,
    shiftName: 'Company Default',
    startTime: settings?.work_start_time || '09:00',
    endTime: settings?.work_end_time || '17:00',
    isSplit: false,
    splitStart2: null,
    splitEnd2: null,
    breakMinutes: 0,
    workDays,
    nightShiftAllowance: 0,
    rosterWeek: null,
  });
}

export function assignmentKey(userId: string, dateIso: string): string {
  return `${userId}::${dateIso.slice(0, 10)}`;
}

export function indexAssignments(
  rows: ShiftAssignmentLike[] | null | undefined
): Map<string, ShiftAssignmentLike> {
  const map = new Map<string, ShiftAssignmentLike>();
  for (const row of rows || []) {
    map.set(assignmentKey(row.user_id, row.assignment_date), row);
  }
  return map;
}

export function formatShiftTimeRange(start: string, end: string): string {
  return `${start} – ${end}`;
}
