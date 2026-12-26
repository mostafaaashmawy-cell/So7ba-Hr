export interface OnboardingChecklistInput {
  companyName?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  workDays?: string[] | null;
  geofencingLat?: number | null;
  geofencingLng?: number | null;
  branchesCount?: number;
  departmentCount: number;
  employeeCount: number;
  adminUserId?: string | null;
  employeeIds: string[];
  enableShifts: boolean;
  shiftCount: number;
  configuredLeaveBalanceCount: number;
  holidayCount: number;
  attendanceCount: number;
  payrollCount: number;
}

export interface OnboardingStepState {
  id: 1 | 2 | 3 | 4 | 5;
  complete: boolean;
  href: string;
  titleEn: string;
  titleAr: string;
  ctaEn: string;
  ctaAr: string;
}

export interface OnboardingChecklistResult {
  steps: OnboardingStepState[];
  completedCount: number;
  totalCount: number;
  allComplete: boolean;
}

function hasCompanyWorkSettings(input: OnboardingChecklistInput): boolean {
  const hasName = Boolean(input.companyName && input.companyName.trim());
  const hasHours = Boolean(input.workStartTime && input.workEndTime);
  const hasWorkDays = Array.isArray(input.workDays) && input.workDays.length > 0;
  const hasGeofence =
    (typeof input.geofencingLat === 'number' && typeof input.geofencingLng === 'number') ||
    (input.branchesCount ?? 0) > 0;
  return hasName && (hasHours || hasWorkDays || hasGeofence);
}

function hasStaffBeyondAdmin(input: OnboardingChecklistInput): boolean {
  if (input.employeeCount <= 1) return false;
  if (!input.adminUserId) return input.employeeCount > 1;
  return input.employeeIds.some((id) => id !== input.adminUserId);
}

function hasLeaveOrShiftSetup(input: OnboardingChecklistInput): boolean {
  if (input.enableShifts) return input.shiftCount > 0;
  return input.configuredLeaveBalanceCount > 0 || input.holidayCount > 0;
}

export function computeOnboardingChecklist(input: OnboardingChecklistInput): OnboardingChecklistResult {
  const steps: OnboardingStepState[] = [
    {
      id: 1,
      complete: hasCompanyWorkSettings(input),
      href: '/dashboard/settings',
      titleEn: 'Company & work settings configured',
      titleAr: 'ضبط بيانات الشركة وساعات العمل',
      ctaEn: 'Open settings',
      ctaAr: 'فتح الإعدادات',
    },
    {
      id: 2,
      complete: input.departmentCount > 0,
      href: '/dashboard/departments',
      titleEn: 'At least one department added',
      titleAr: 'إضافة قسم واحد على الأقل',
      ctaEn: 'Add department',
      ctaAr: 'إضافة قسم',
    },
    {
      id: 3,
      complete: hasStaffBeyondAdmin(input),
      href: '/dashboard/employees',
      titleEn: 'At least one employee added',
      titleAr: 'إضافة موظف واحد على الأقل',
      ctaEn: 'Add employee',
      ctaAr: 'إضافة موظف',
    },
    {
      id: 4,
      complete: hasLeaveOrShiftSetup(input),
      href: input.enableShifts ? '/dashboard/shifts' : '/dashboard/leaves',
      titleEn: input.enableShifts
        ? 'At least one shift template configured'
        : 'Leave balances or a holiday configured',
      titleAr: input.enableShifts
        ? 'إعداد قالب وردية واحد على الأقل'
        : 'ضبط أرصدة الإجازات أو إضافة عطلة',
      ctaEn: input.enableShifts ? 'Open shifts' : 'Open leaves',
      ctaAr: input.enableShifts ? 'فتح الورديات' : 'فتح الإجازات',
    },
    {
      id: 5,
      complete: input.attendanceCount > 0 || input.payrollCount > 0,
      href: input.attendanceCount > 0 ? '/dashboard/attendance' : '/dashboard/payroll',
      titleEn: 'First attendance recorded or payroll saved',
      titleAr: 'تسجيل أول حضور أو حفظ أول مسير رواتب',
      ctaEn: 'Open attendance',
      ctaAr: 'فتح الحضور',
    },
  ];

  const completedCount = steps.filter((step) => step.complete).length;
  return {
    steps,
    completedCount,
    totalCount: steps.length,
    allComplete: completedCount === steps.length,
  };
}
