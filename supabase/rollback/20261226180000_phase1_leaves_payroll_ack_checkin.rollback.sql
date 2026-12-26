-- ==============================================================================
-- Rollback: 20261226180000_phase1_leaves_payroll_ack_checkin.rollback.sql
-- Reverses Phase 1 schema additions. Does not restore hardcoded leave defaults
-- and does not modify protected RPCs.
-- ==============================================================================

DROP FUNCTION IF EXISTS public.acknowledge_my_payslip(UUID);

ALTER TABLE public.payroll_records
  DROP COLUMN IF EXISTS acknowledged_at,
  DROP COLUMN IF EXISTS acknowledged_by;

ALTER TABLE public.tenant_settings
  DROP COLUMN IF EXISTS allow_multiple_checkins_per_day;

DROP TRIGGER IF EXISTS trg_sync_and_guard_leave_request ON public.leaves_permissions;
DROP FUNCTION IF EXISTS public.sync_and_guard_leave_request();
DROP FUNCTION IF EXISTS public.count_tenant_leave_workdays(UUID, DATE, DATE);

DROP POLICY IF EXISTS "Holidays: manage by super_admin" ON public.holidays;
DROP POLICY IF EXISTS "Holidays: select tenant" ON public.holidays;
DROP TABLE IF EXISTS public.holidays;

DROP INDEX IF EXISTS idx_leaves_permissions_user_range;

ALTER TABLE public.leaves_permissions
  DROP COLUMN IF EXISTS start_date,
  DROP COLUMN IF EXISTS end_date,
  DROP COLUMN IF EXISTS days_count;

ALTER TABLE public.users
  DROP COLUMN IF EXISTS casual_leave_allowance,
  DROP COLUMN IF EXISTS sick_leave_allowance;

ALTER TABLE public.users
  ALTER COLUMN annual_leave_allowance SET DEFAULT 21;
