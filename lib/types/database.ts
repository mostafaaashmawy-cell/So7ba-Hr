import type { OrderKind, PlanTier } from '@/lib/plans';

export type UserRole = 'employee' | 'manager' | 'super_admin';
export type LeavePermType = 'leave' | 'permission';

export interface BranchLocation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radius: number; // in meters
  map_url?: string;
}

export interface ShiftRecord {
  id: string;
  tenant_id: string;
  name: string;
  start_time: string; // e.g. "08:00"
  end_time: string;   // e.g. "16:00"
  night_shift_allowance?: number; // e.g. 500 EGP
  is_split?: boolean;
  split_start_time_2?: string | null; // e.g. "17:00"
  split_end_time_2?: string | null;   // e.g. "21:00"
  break_minutes?: number; // e.g. 60
  work_days?: string[];
  roster_type?: 'fixed' | 'rotational_2week';
  roster_week_b_days?: string[];
  created_at?: string;
}

export type ShiftSwapStatus =
  | 'pending'
  | 'pending_peer'
  | 'pending_admin'
  | 'declined_by_peer'
  | 'approved'
  | 'rejected';

export interface ShiftAssignmentRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  shift_id: string;
  assignment_date: string;
  source: 'roster' | 'swap' | string;
  swap_id?: string | null;
  created_at?: string;
  updated_at?: string;
  shift?: ShiftRecord | null;
}

export interface ShiftSwapRequestRecord {
  id: string;
  tenant_id: string;
  requester_id: string;
  target_user_id: string;
  requested_date: string;
  requester_shift_id?: string | null;
  target_shift_id?: string | null;
  status: ShiftSwapStatus;
  notes?: string | null;
  created_at?: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  peer_responded_at?: string | null;
  requester?: UserProfile;
  target_user?: UserProfile;
  requester_shift?: ShiftRecord | null;
  target_shift?: ShiftRecord | null;
}

export interface SystemAuditLogRecord {
  id: string;
  tenant_id: string;
  actor_id: string;
  action_type: string;
  entity_name: string;
  entity_id?: string | null;
  target_entity?: string;
  target_id?: string | null;
  ip_address?: string | null;
  user_agent?: string | null;
  old_values?: Record<string, unknown> | null;
  new_values?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
  created_at?: string;
  actor?: UserProfile;
}

export interface TenantSettings {
  tenant_id: string;
  industry?: string;
  branches?: BranchLocation[];
  enable_advances: boolean;
  enable_commissions: boolean;
  enable_insurances: boolean;
  enable_shifts: boolean;
  enable_holiday_work_comp?: boolean;
  enable_income_tax?: boolean;
  
  // Overtime Engine
  enable_overtime?: boolean;
  overtime_rate_multiplier?: number; // e.g. 1.5, 2.0
  overtime_calculation_mode?: 'multiplier' | 'fixed_rate';
  overtime_fixed_rate?: number; // e.g. 50 EGP/hour

  work_start_time?: string; // e.g. "09:00"
  work_end_time?: string;   // e.g. "17:00"
  work_days?: string[];     // e.g. ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"]
  grace_period_mins?: number; // e.g. 15
  lateness_mode?: 'tiered' | 'percentage_per_minute';
  minute_deduction_rate?: number; // e.g. 0.005 (0.5% per minute)
  max_advance_percentage?: number; // e.g. 50 (%)
  advance_eligibility_day?: number; // e.g. 15 (after 15th of the month)
  max_monthly_tenant_advance_budget?: number; // e.g. 50000 EGP company budget
  lateness_policy?: {
    thresholds: Array<{ mins: number; deduction: number }>;
  };
  geofencing_lat?: number | null;
  geofencing_lng?: number | null;
  geofencing_radius?: number;
  leave_approval_mode?: 'auto_approve' | 'hierarchical';
  payroll_cycle_start_day?: number; // e.g. 1 (1st to end of month) or 26 (26th to 25th)
  payroll_cycle_type?: 'calendar_month' | 'custom_cutoff';
  logo_url?: string | null;
  allow_multiple_checkins_per_day?: boolean;
  onboarding_dismissed?: boolean;
}

export interface HolidayRecord {
  id: string;
  tenant_id: string;
  holiday_date: string;
  name?: string | null;
  created_at?: string;
}

export type AdjustmentType = 'bonus' | 'penalty' | 'deduction' | 'holiday_comp' | 'other';
export type AdjustmentStatus = 'pending' | 'dept_approved' | 'approved' | 'rejected';

export interface FinancialAdjustmentRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  type: AdjustmentType;
  amount: number;
  month: string;
  description?: string | null;
  status: AdjustmentStatus;
  rejection_reason?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at?: string;
  user?: UserProfile;
  reviewer?: UserProfile;
}

export type PayoutMethod = 'bank_transfer' | 'instapay' | 'e_wallet' | 'cash' | 'fawry';
export type MilitaryStatus = 'completed' | 'exempted' | 'postponed' | 'not_applicable';

export interface UserProfile {
  id: string;
  full_name: string;
  full_name_ar?: string | null;
  full_name_en?: string | null;
  email?: string | null;
  role: UserRole;
  is_platform_admin?: boolean;
  basic_salary: number;
  kpi_unit: string;
  manager_id: string | null;
  fawry_mobile_number?: string | null;
  created_at?: string;
  updated_at?: string;

  // Personal & Identity (MENA / Egyptian HR)
  mobile?: string | null;
  national_id?: string | null;
  id_number?: string | null;
  id_expiry_date?: string | null;
  residence_expiry?: string | null;
  passport_expiry?: string | null;
  id_photo_url?: string | null;
  national_id_front_url?: string | null;
  national_id_back_url?: string | null;
  age?: number | null;
  birth_date?: string | null;
  birth_cert_url?: string | null;
  qualification?: string | null;
  qualification_url?: string | null;
  graduation_cert_url?: string | null;
  address?: string | null;
  emergency_contact_phone?: string | null;
  emergency_contact_relation?: string | null;
  military_status?: MilitaryStatus | string | null;
  military_cert_url?: string | null;

  // Employment & Contracts
  job_title?: string | null;
  department_id?: string | null;
  hire_date?: string | null;
  contract_type?: string | null;
  probation_period?: number | null;
  probation_end_date?: string | null;
  contract_end_date?: string | null;
  criminal_record_url?: string | null;
  annual_leave_allowance?: number | null;
  casual_leave_allowance?: number | null;
  sick_leave_allowance?: number | null;
  tenant_id?: string | null;
  tenant_name?: string | null;

  // Financials & Payout Channels
  commission_rate?: number | null;
  income_tax_rate?: number | null;
  social_insurance?: number | null;
  health_insurance?: number | null;
  insurance_number?: string | null;
  insurance_print_url?: string | null;
  payment_method?: string | null;
  payout_method?: PayoutMethod | string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  iban?: string | null;
  wallet_phone_number?: string | null;
  instapay_handle?: string | null;

  // Remote & Flexible Work
  is_remote?: boolean | null;
  is_flexible?: boolean | null;
  required_daily_hours?: number | null;
  shift_id?: string | null;

  // Working Hours Granularity
  custom_schedule_enabled?: boolean | null;
  custom_start_time?: string | null;
  custom_end_time?: string | null;
  custom_work_days?: string[] | null;
  branch_id?: string | null;
  
  // Relations
  department?: DepartmentRecord | null;
  manager?: UserProfile | null;
  shift?: ShiftRecord | null;
}

export interface AttendanceRecord {
  id: string;
  user_id: string;
  check_in_time: string;
  check_out_time: string | null;
  lat: number | null;
  lng: number | null;
  date: string;
  created_at?: string;
  user?: UserProfile;
  tenant_id?: string;
  is_remote?: boolean;
  check_in_note?: string | null;
  check_out_note?: string | null;
  is_missing_checkout?: boolean;
  overtime_minutes?: number | null;
}

export interface LeavePermissionApprovalStep {
  stage?: string;
  role?: string;
  reviewer_id?: string;
  reviewer_name?: string;
  action: 'approved' | 'rejected' | 'pending';
  note?: string;
  timestamp?: string;
}

export interface LeavePermissionRecord {
  id: string;
  user_id: string;
  type: LeavePermType;
  leave_sub_type?: 'annual' | 'casual' | 'sick' | 'unpaid' | string | null;
  date: string;
  start_date?: string | null;
  end_date?: string | null;
  days_count?: number | null;
  status: string;
  timeframe?: string | null;
  excuse_time?: string | null;
  approval_trail?: LeavePermissionApprovalStep[];
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  rejection_reason?: string | null;
  created_at?: string;
  user?: UserProfile;
}

export interface EmployeeTargetRecord {
  id: string;
  tenant_id?: string;
  user_id: string;
  month: string;
  target_amount: number;
  achieved_amount?: number;
  kpi_metric_name?: string;
  unit?: string;
  commission_percentage?: number;
  bonus_threshold?: number;
  notes?: string | null;
  created_at?: string;
  user?: UserProfile;
}

export interface PayrollRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  month: string;
  cycle_start_date: string;
  cycle_end_date: string;
  basic_salary: number;
  gross_earnings: number;
  total_deductions: number;
  net_salary: number;
  payment_status: 'paid' | 'unpaid' | string;
  payment_method?: string | null;
  paid_at?: string | null;
  paid_by?: string | null;
  commission_total?: number;
  commission_paid?: number;
  commission_deferred?: number;
  deferred_notes?: string | null;
  details?: Record<string, unknown> | null;
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  created_at?: string;
  updated_at?: string;
  user?: UserProfile;
}

export interface KpiEntryRecord {
  id: string;
  user_id: string;
  date: string;
  amount: number;
  unit: string;
  notes?: string | null;
  created_at?: string;
  user?: UserProfile;
}

export interface DepartmentRecord {
  id: string;
  tenant_id?: string;
  name: string;
  created_at?: string;
}

export interface HolidayWorkRecord {
  id: string;
  user_id: string;
  working_date: string;
  notes: string | null;
  created_by?: string | null;
  created_at?: string;
  user?: UserProfile;
}

export interface EvaluationRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  evaluated_by?: string | null;
  month: string;
  star_punctuality: number;
  star_quality: number;
  star_problem_solving: number;
  star_communication: number;
  notes?: string | null;
  created_at?: string;
  user?: UserProfile;
  reviewer?: UserProfile;
}

export interface AdvanceRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  amount: number;
  month: string;
  status: 'pending' | 'approved' | 'rejected';
  notes?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  rejection_reason?: string | null;
  created_at?: string;
  user?: UserProfile;
}

export interface TenantRecord {
  id: string;
  name: string;
  plan: string;
  plan_tier?: PlanTier | null;
  logo_url?: string | null;
  subscription_status?: 'active' | 'suspended' | 'expired';
  subscription_plan?: 'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom';
  subscription_expires_at?: string | null;
  max_employees?: number | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  created_at?: string;
  updated_at?: string;
  user_count?: number;
  super_admin?: UserProfile | null;
}

export interface PlatformMetrics {
  total_tenants: number;
  total_users: number;
  pending_invitations: number;
  total_annual: number;
  total_monthly: number;
  total_revenue: number;
}

export interface TenantInvitationRecord {
  id: string;
  token: string;
  company_name: string;
  email?: string | null;
  role: UserRole;
  is_used: boolean;
  used_by?: string | null;
  used_at?: string | null;
  expires_at: string;
  created_at?: string;
  created_by?: string | null;
  plan_type?: 'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom' | string;
  plan_tier?: PlanTier | null;
  extra_seats?: number | null;
  extra_seat_unit_price?: number | null;
  amount_paid?: number;
  payment_method?: 'offline' | 'stripe' | 'paymob' | 'fawry' | 'cash' | 'bank_transfer' | string;
  notes?: string | null;
}

export interface SubscriptionOrderRecord {
  id: string;
  order_number: string;
  tenant_id?: string | null;
  company_name: string;
  admin_email?: string | null;
  admin_phone?: string | null;
  plan_type: 'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom' | string;
  plan_tier?: PlanTier | null;
  order_kind?: OrderKind | null;
  parent_order_id?: string | null;
  extra_seats?: number | null;
  extra_seat_unit_price?: number | null;
  billing_cycle?: string;
  amount: number;
  currency?: string;
  payment_method: 'bank_transfer' | 'instapay' | 'cash' | 'vodafone_cash' | 'cheque' | 'credit_card' | 'fawry' | string;
  payment_status: 'paid' | 'pending' | 'failed' | 'refunded' | string;
  payment_reference?: string | null;
  invoice_date?: string;
  starts_at?: string | null;
  expires_at?: string | null;
  applied_at?: string | null;
  notes?: string | null;
  invitation_id?: string | null;
  created_at?: string;
  created_by?: string | null;
  tenant?: TenantRecord;
}

export interface PlatformMarketingExpenseRecord {
  id: string;
  channel: 'meta' | 'google' | 'tiktok' | 'linkedin' | 'twitter' | 'offline' | 'other' | string;
  campaign_name?: string | null;
  amount: number;
  currency: string;
  date_spent: string;
  period_month: string;
  impressions?: number;
  clicks?: number;
  leads_count?: number;
  notes?: string | null;
  created_at?: string;
  created_by?: string | null;
  updated_at?: string;
}

