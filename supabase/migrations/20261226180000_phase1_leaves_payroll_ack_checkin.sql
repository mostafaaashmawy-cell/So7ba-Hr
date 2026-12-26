-- ==============================================================================
-- Migration: 20261226180000_phase1_leaves_payroll_ack_checkin.sql
-- Phase 1 Humai HR enhancements:
--   1. Multi-day leaves (start_date / end_date / days_count) with date backfill
--   2. Super-admin configurable leave balances (annual / casual / sick), nullable
--   3. Tenant public holidays table
--   4. Overlap guard for pending/approved leave ranges
--   5. payroll_records acknowledgment columns + acknowledge_my_payslip RPC
--   6. tenant_settings.allow_multiple_checkins_per_day (default false)
--
-- Does NOT modify: add_financial_adjustment, get_attendance_summary,
-- get_leaves_summary, get_employee_info, wa_resolve_actor, request_salary_advance,
-- check_in_with_geofence, get_platform_metrics, generate_client_invitation,
-- claim_activation_token, create_tenant_and_bootstrap, handle_new_user,
-- admin_provision_employee.
--
-- Does NOT hardcode Egyptian Labor Law leave numbers, tax/insurance rates,
-- or a night-shift allowance amount.
--
-- Apply only after owner review. Do NOT apply automatically to production.
-- Rollback: supabase/rollback/20261226180000_phase1_leaves_payroll_ack_checkin.rollback.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Leave balances: keep annual_leave_allowance, add casual/sick, drop hardcoded default
-- ------------------------------------------------------------------------------
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS casual_leave_allowance INTEGER,
  ADD COLUMN IF NOT EXISTS sick_leave_allowance INTEGER;

ALTER TABLE public.users
  ALTER COLUMN annual_leave_allowance DROP DEFAULT;

COMMENT ON COLUMN public.users.annual_leave_allowance IS
  'Super-admin configured annual leave days. NULL means the balance is not configured yet.';
COMMENT ON COLUMN public.users.casual_leave_allowance IS
  'Super-admin configured casual leave days. NULL means the balance is not configured yet.';
COMMENT ON COLUMN public.users.sick_leave_allowance IS
  'Super-admin configured sick leave days. NULL means the balance is not configured yet.';

-- ------------------------------------------------------------------------------
-- 2. Multi-day leave columns + backfill so `date` stays the start date
-- ------------------------------------------------------------------------------
ALTER TABLE public.leaves_permissions
  ADD COLUMN IF NOT EXISTS start_date DATE,
  ADD COLUMN IF NOT EXISTS end_date DATE,
  ADD COLUMN IF NOT EXISTS days_count INTEGER;

UPDATE public.leaves_permissions
SET
  start_date = COALESCE(start_date, date),
  end_date = COALESCE(end_date, date),
  days_count = COALESCE(days_count, 1)
WHERE start_date IS NULL
   OR end_date IS NULL
   OR days_count IS NULL;

ALTER TABLE public.leaves_permissions
  ALTER COLUMN start_date SET DEFAULT NULL,
  ALTER COLUMN end_date SET DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_leaves_permissions_user_range
  ON public.leaves_permissions (user_id, type, start_date, end_date);

-- ------------------------------------------------------------------------------
-- 3. Public holidays configured per tenant
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.holidays (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  holiday_date DATE NOT NULL,
  name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, holiday_date)
);

CREATE INDEX IF NOT EXISTS idx_holidays_tenant_date
  ON public.holidays (tenant_id, holiday_date);

ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Holidays: select tenant" ON public.holidays;
CREATE POLICY "Holidays: select tenant" ON public.holidays
  FOR SELECT
  TO authenticated
  USING (tenant_id = (SELECT public.auth_tenant_id()));

DROP POLICY IF EXISTS "Holidays: manage by super_admin" ON public.holidays;
CREATE POLICY "Holidays: manage by super_admin" ON public.holidays
  FOR ALL
  TO authenticated
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (SELECT public.auth_user_role()) = 'super_admin'
  )
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (SELECT public.auth_user_role()) = 'super_admin'
  );

-- ------------------------------------------------------------------------------
-- 4. Workday counter used by leave triggers
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.count_tenant_leave_workdays(
  p_tenant_id UUID,
  p_start DATE,
  p_end DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_work_days JSONB;
  v_count INTEGER := 0;
  v_day DATE;
  v_name TEXT;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RETURN 0;
  END IF;

  SELECT ts.work_days
    INTO v_work_days
  FROM public.tenant_settings ts
  WHERE ts.tenant_id = p_tenant_id;

  IF v_work_days IS NULL OR jsonb_typeof(v_work_days) <> 'array' OR jsonb_array_length(v_work_days) = 0 THEN
    v_work_days := '["Sunday","Monday","Tuesday","Wednesday","Thursday"]'::jsonb;
  END IF;

  v_day := p_start;
  WHILE v_day <= p_end LOOP
    v_name := CASE EXTRACT(DOW FROM v_day)
      WHEN 0 THEN 'Sunday'
      WHEN 1 THEN 'Monday'
      WHEN 2 THEN 'Tuesday'
      WHEN 3 THEN 'Wednesday'
      WHEN 4 THEN 'Thursday'
      WHEN 5 THEN 'Friday'
      ELSE 'Saturday'
    END;

    IF v_work_days ? v_name
       AND NOT EXISTS (
         SELECT 1
         FROM public.holidays h
         WHERE h.tenant_id = p_tenant_id
           AND h.holiday_date = v_day
       )
    THEN
      v_count := v_count + 1;
    END IF;

    v_day := v_day + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.count_tenant_leave_workdays(UUID, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.count_tenant_leave_workdays(UUID, DATE, DATE) TO authenticated;

-- ------------------------------------------------------------------------------
-- 5. Keep date/start/end/days_count in sync, block overlaps, enforce configured balances
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_and_guard_leave_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_allowance INTEGER;
  v_used INTEGER;
  v_holiday_extra INTEGER := 0;
  v_sub TEXT;
BEGIN
  IF NEW.start_date IS NULL THEN
    NEW.start_date := NEW.date;
  END IF;
  IF NEW.date IS NULL THEN
    NEW.date := NEW.start_date;
  END IF;
  IF NEW.end_date IS NULL THEN
    NEW.end_date := NEW.start_date;
  END IF;

  NEW.date := NEW.start_date;

  IF NEW.end_date < NEW.start_date THEN
    RAISE EXCEPTION 'Leave end date must be on or after the start date';
  END IF;

  IF NEW.type::text = 'permission' THEN
    NEW.end_date := NEW.start_date;
    NEW.days_count := 1;
  ELSE
    NEW.days_count := public.count_tenant_leave_workdays(NEW.tenant_id, NEW.start_date, NEW.end_date);
    IF NEW.days_count <= 0 THEN
      IF TG_OP = 'INSERT' THEN
        RAISE EXCEPTION 'Leave range contains no working days after excluding weekends and public holidays';
      END IF;
      NEW.days_count := 1;
    END IF;
  END IF;

  IF NEW.status IN ('pending', 'approved', 'active') THEN
    IF EXISTS (
      SELECT 1
      FROM public.leaves_permissions lp
      WHERE lp.user_id = NEW.user_id
        AND lp.id IS DISTINCT FROM NEW.id
        AND lp.type = NEW.type
        AND lp.status IN ('pending', 'approved', 'active')
        AND COALESCE(lp.start_date, lp.date) <= NEW.end_date
        AND COALESCE(lp.end_date, lp.date) >= NEW.start_date
    ) THEN
      RAISE EXCEPTION 'Overlapping pending or approved request already exists for this date range';
    END IF;
  END IF;

  IF NEW.type::text = 'leave'
     AND NEW.status IN ('pending', 'approved', 'active')
     AND COALESCE(NEW.leave_sub_type, 'annual') <> 'unpaid'
  THEN
    v_sub := COALESCE(NEW.leave_sub_type, 'annual');

    SELECT CASE v_sub
      WHEN 'casual' THEN u.casual_leave_allowance
      WHEN 'sick' THEN u.sick_leave_allowance
      ELSE u.annual_leave_allowance
    END
      INTO v_allowance
    FROM public.users u
    WHERE u.id = NEW.user_id;

    IF v_allowance IS NOT NULL THEN
      IF v_sub = 'annual' THEN
        SELECT COUNT(*)::int
          INTO v_holiday_extra
        FROM public.holiday_work hw
        WHERE hw.user_id = NEW.user_id;
      END IF;

      SELECT COALESCE(SUM(COALESCE(lp.days_count, 1)), 0)::int
        INTO v_used
      FROM public.leaves_permissions lp
      WHERE lp.user_id = NEW.user_id
        AND lp.id IS DISTINCT FROM NEW.id
        AND lp.type::text = 'leave'
        AND lp.status IN ('pending', 'approved', 'active')
        AND COALESCE(lp.leave_sub_type, 'annual') = v_sub;

      IF (v_used + NEW.days_count) > (v_allowance + v_holiday_extra) THEN
        RAISE EXCEPTION 'Leave request exceeds the remaining configured balance for this leave type';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Recompute days_count for existing rows before the overlap/balance trigger is attached.
UPDATE public.leaves_permissions lp
SET days_count = CASE
  WHEN lp.type::text = 'permission' THEN 1
  ELSE GREATEST(public.count_tenant_leave_workdays(lp.tenant_id, COALESCE(lp.start_date, lp.date), COALESCE(lp.end_date, lp.date)), 1)
END
WHERE lp.tenant_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_sync_and_guard_leave_request ON public.leaves_permissions;
CREATE TRIGGER trg_sync_and_guard_leave_request
BEFORE INSERT OR UPDATE ON public.leaves_permissions
FOR EACH ROW
EXECUTE FUNCTION public.sync_and_guard_leave_request();

-- ------------------------------------------------------------------------------
-- 6. Same-day check-in re-entry policy (UI-enforced; RPC left unchanged)
-- ------------------------------------------------------------------------------
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS allow_multiple_checkins_per_day BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tenant_settings.allow_multiple_checkins_per_day IS
  'When false, employees cannot start a second check-in after completing check-in and check-out on the same Cairo day.';

-- ------------------------------------------------------------------------------
-- 7. Payslip acknowledgment
-- ------------------------------------------------------------------------------
ALTER TABLE public.payroll_records
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES public.users(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.acknowledge_my_payslip(p_payroll_record_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.payroll_records%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO v_row
  FROM public.payroll_records
  WHERE id = p_payroll_record_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payslip not found';
  END IF;

  IF v_row.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You can only acknowledge your own payslip';
  END IF;

  IF v_row.tenant_id IS DISTINCT FROM public.auth_tenant_id() THEN
    RAISE EXCEPTION 'Tenant mismatch';
  END IF;

  IF v_row.payment_status IS DISTINCT FROM 'paid' THEN
    RAISE EXCEPTION 'Only a paid payslip can be acknowledged';
  END IF;

  UPDATE public.payroll_records
  SET
    acknowledged_at = COALESCE(acknowledged_at, now()),
    acknowledged_by = auth.uid()
  WHERE id = p_payroll_record_id
  RETURNING acknowledged_at INTO v_row.acknowledged_at;

  RETURN v_row.acknowledged_at;
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_my_payslip(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_my_payslip(UUID) TO authenticated;
