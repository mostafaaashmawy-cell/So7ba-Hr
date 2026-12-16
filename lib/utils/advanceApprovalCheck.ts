import type { TenantSettings } from '@/lib/types/database';

export interface AdvanceOverrideCheckInput {
  advanceId: string;
  userId: string;
  amount: number;
  month?: string | null;
  createdAt?: string | null;
  employeeBasicSalary: number | null | undefined;
  settings: Partial<TenantSettings> | null | undefined;
  allTenantAdvances: Array<{
    id: string;
    user_id: string;
    amount: number;
    month?: string | null;
    created_at?: string | null;
    status: string;
  }>;
  isRtl: boolean;
}

function getMonthPrefix(monthOrIso?: string | null, fallbackMonthPrefix?: string): string {
  if (monthOrIso && monthOrIso.length >= 7) {
    return monthOrIso.slice(0, 7);
  }
  return fallbackMonthPrefix || '';
}

/**
 * Evaluates whether approving a pending salary advance exceeds any company rule
 * (`advance_eligibility_day`, `basic_salary <= 0`, `max_advance_percentage`, or
 * `max_monthly_tenant_advance_budget`) so the Super Admin UI can display a clear
 * bilingual override confirmation warning before invoking `review_advance`.
 */
export function evaluateAdvanceOverrideWarnings(input: AdvanceOverrideCheckInput): string[] {
  const {
    advanceId,
    userId,
    amount,
    month,
    createdAt,
    employeeBasicSalary,
    settings,
    allTenantAdvances,
    isRtl,
  } = input;

  const warnings: string[] = [];

  const maxPct = Number(settings?.max_advance_percentage ?? 50);
  const eligibilityDay = Number(settings?.advance_eligibility_day ?? 15);
  const tenantBudget = Number(settings?.max_monthly_tenant_advance_budget ?? 0);

  const cairoNowStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }); // YYYY-MM-DD
  const cairoMonthPrefix = cairoNowStr.slice(0, 7);
  const cairoDayOfMonth = Number(cairoNowStr.slice(8, 10));

  const advMonthPrefix = getMonthPrefix(month, getMonthPrefix(createdAt, cairoMonthPrefix));

  // 1. Eligibility day check (within current/future Cairo calendar month)
  if (advMonthPrefix >= cairoMonthPrefix && cairoDayOfMonth < eligibilityDay) {
    warnings.push(
      isRtl
        ? `اليوم الحالي (${cairoDayOfMonth}) يسبق يوم فتح السلف المحدد في سياسة الشركة (يوم ${eligibilityDay} من الشهر).`
        : `Today (day ${cairoDayOfMonth}) is earlier than the company advance eligibility day (day ${eligibilityDay} of the month).`
    );
  }

  // 2. Explicit basic_salary <= 0 check
  const salary = Number(employeeBasicSalary ?? 0);
  if (salary <= 0) {
    warnings.push(
      isRtl
        ? 'الراتب الأساسي المسجل للموظف هو 0 ج.م (الحد المسموح للسلفة 0 ج.م).'
        : 'Employee basic salary is 0 EGP (standard calculated advance limit is 0 EGP).'
    );
  }

  // 3. Per-employee monthly salary percentage cap
  const maxAllowed = Math.round(Math.max(salary, 0) * (maxPct / 100));
  const empApprovedThisMonth = allTenantAdvances
    .filter(
      (a) =>
        a.id !== advanceId &&
        a.user_id === userId &&
        a.status === 'approved' &&
        getMonthPrefix(a.month, getMonthPrefix(a.created_at, '')) === advMonthPrefix
    )
    .reduce((sum, a) => sum + Number(a.amount || 0), 0);

  const projectedEmpTotal = empApprovedThisMonth + Number(amount || 0);
  if (projectedEmpTotal > maxAllowed) {
    warnings.push(
      isRtl
        ? `إجمالي سلف الموظف المعتمدة لهذا الشهر سيصبح ${projectedEmpTotal.toLocaleString()} ج.م، وهو يتجاوز حد ${maxPct}% من الراتب الأساسي (${maxAllowed.toLocaleString()} ج.م).`
        : `Employee's approved advances for ${advMonthPrefix} would reach ${projectedEmpTotal.toLocaleString()} EGP, exceeding the ${maxPct}% salary cap (${maxAllowed.toLocaleString()} EGP).`
    );
  }

  // 4. Company-wide monthly advance budget cap (when > 0)
  if (tenantBudget > 0) {
    const tenantApprovedThisMonth = allTenantAdvances
      .filter(
        (a) =>
          a.id !== advanceId &&
          a.status === 'approved' &&
          getMonthPrefix(a.month, getMonthPrefix(a.created_at, '')) === advMonthPrefix
      )
      .reduce((sum, a) => sum + Number(a.amount || 0), 0);

    const projectedTenantTotal = tenantApprovedThisMonth + Number(amount || 0);
    if (projectedTenantTotal > tenantBudget) {
      warnings.push(
        isRtl
          ? `إجمالي سلف الشركة المعتمدة لشهر ${advMonthPrefix} سيصبح ${projectedTenantTotal.toLocaleString()} ج.م، متجاوزاً الميزانية الشهرية المعتمدة (${tenantBudget.toLocaleString()} ج.م).`
          : `Total company approved advances for ${advMonthPrefix} would reach ${projectedTenantTotal.toLocaleString()} EGP, exceeding the monthly company budget (${tenantBudget.toLocaleString()} EGP).`
      );
    }
  }

  return warnings;
}
