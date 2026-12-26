/**
 * Pure HR expiry helpers using Africa/Cairo calendar dates.
 * Date-only values (YYYY-MM-DD) are compared as calendar days so a document
 * that expires today stays valid through the end of that Cairo day.
 */

export type ExpiryAlertType = 'contract' | 'probation' | 'national_id' | 'residence' | 'passport';
export type ExpiryStatus = 'expired' | 'critical_14d' | 'warning_30d' | 'ok';

export const EXPIRY_ALERT_TYPES: ExpiryAlertType[] = [
  'contract',
  'probation',
  'national_id',
  'residence',
  'passport',
];

export const EXPIRY_WARNING_DAYS = 30;
export const EXPIRY_CRITICAL_DAYS = 14;

export interface EmployeeExpirySource {
  id: string;
  full_name?: string | null;
  manager_id?: string | null;
  contract_end_date?: string | null;
  probation_end_date?: string | null;
  /** Existing national-ID expiry column on `users`. */
  id_expiry_date?: string | null;
  residence_expiry?: string | null;
  passport_expiry?: string | null;
}

export interface ExpiryItem {
  userId: string;
  fullName: string;
  managerId: string | null;
  alertType: ExpiryAlertType;
  expiryDate: string;
  daysRemaining: number;
  status: ExpiryStatus;
}

export interface ExpirySummaryCounts {
  expired: number;
  critical_14d: number;
  warning_30d: number;
  ok: number;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function getCairoCalendarDate(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}

export function parseDateOnly(value: string | null | undefined): { year: number; month: number; day: number } | null {
  if (!value) return null;
  const match = value.trim().slice(0, 10).match(DATE_ONLY);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function utcDayNumber(parts: { year: number; month: number; day: number }): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/**
 * Whole calendar days from `today` until `expiryDate`.
 * Positive = still valid, 0 = expires today, negative = already expired.
 */
export function daysRemainingUntil(
  expiryDate: string | null | undefined,
  todayCairo: string = getCairoCalendarDate()
): number | null {
  const expiry = parseDateOnly(expiryDate);
  const today = parseDateOnly(todayCairo);
  if (!expiry || !today) return null;
  return Math.round((utcDayNumber(expiry) - utcDayNumber(today)) / 86_400_000);
}

export function classifyExpiryStatus(daysRemaining: number | null): ExpiryStatus | null {
  if (daysRemaining === null) return null;
  if (daysRemaining < 0) return 'expired';
  if (daysRemaining <= EXPIRY_CRITICAL_DAYS) return 'critical_14d';
  if (daysRemaining <= EXPIRY_WARNING_DAYS) return 'warning_30d';
  return 'ok';
}

export function expiryDateForType(employee: EmployeeExpirySource, alertType: ExpiryAlertType): string | null {
  switch (alertType) {
    case 'contract':
      return employee.contract_end_date?.slice(0, 10) || null;
    case 'probation':
      return employee.probation_end_date?.slice(0, 10) || null;
    case 'national_id':
      return employee.id_expiry_date?.slice(0, 10) || null;
    case 'residence':
      return employee.residence_expiry?.slice(0, 10) || null;
    case 'passport':
      return employee.passport_expiry?.slice(0, 10) || null;
    default:
      return null;
  }
}

export function collectEmployeeExpiries(
  employee: EmployeeExpirySource,
  todayCairo: string = getCairoCalendarDate()
): ExpiryItem[] {
  const items: ExpiryItem[] = [];
  for (const alertType of EXPIRY_ALERT_TYPES) {
    const expiryDate = expiryDateForType(employee, alertType);
    const daysRemaining = daysRemainingUntil(expiryDate, todayCairo);
    const status = classifyExpiryStatus(daysRemaining);
    if (!expiryDate || daysRemaining === null || !status) continue;
    items.push({
      userId: employee.id,
      fullName: employee.full_name || '',
      managerId: employee.manager_id ?? null,
      alertType,
      expiryDate,
      daysRemaining,
      status,
    });
  }
  return items;
}

export function collectTenantExpiries(
  employees: EmployeeExpirySource[],
  todayCairo: string = getCairoCalendarDate()
): ExpiryItem[] {
  return employees.flatMap((employee) => collectEmployeeExpiries(employee, todayCairo));
}

export function summarizeExpiryItems(items: ExpiryItem[]): ExpirySummaryCounts {
  return items.reduce<ExpirySummaryCounts>(
    (acc, item) => {
      acc[item.status] += 1;
      return acc;
    },
    { expired: 0, critical_14d: 0, warning_30d: 0, ok: 0 }
  );
}

export function filterActionableExpiries(items: ExpiryItem[]): ExpiryItem[] {
  return items.filter((item) => item.status !== 'ok');
}

export function expiryTypeLabel(alertType: ExpiryAlertType, isRtl: boolean): string {
  switch (alertType) {
    case 'contract':
      return isRtl ? 'التعاقد' : 'Contract';
    case 'probation':
      return isRtl ? 'فترة التجربة' : 'Probation';
    case 'national_id':
      return isRtl ? 'الرقم القومي' : 'National ID';
    case 'residence':
      return isRtl ? 'الإقامة' : 'Residence';
    case 'passport':
      return isRtl ? 'جواز السفر' : 'Passport';
    default:
      return alertType;
  }
}

export function expiryStatusLabel(status: ExpiryStatus, isRtl: boolean): string {
  switch (status) {
    case 'expired':
      return isRtl ? 'منتهٍ' : 'Expired';
    case 'critical_14d':
      return isRtl ? 'خلال 14 يوماً' : 'Within 14 days';
    case 'warning_30d':
      return isRtl ? 'خلال 30 يوماً' : 'Within 30 days';
    case 'ok':
      return isRtl ? 'سارٍ' : 'Valid';
    default:
      return status;
  }
}

export function shouldNotifyThreshold(daysRemaining: number, thresholdDays: 14 | 30): boolean {
  if (daysRemaining < 0) return false;
  if (thresholdDays === 14) return daysRemaining <= 14;
  return daysRemaining <= 30;
}
