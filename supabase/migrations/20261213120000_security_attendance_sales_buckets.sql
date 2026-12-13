-- ==============================================================================
-- Migration: 20261213120000_security_attendance_sales_buckets.sql
-- PR A — Security Hardening (Storage twin bucket, Attendance self-edit guard,
--        Sales logs team scoping)
--
-- Summary:
--   1. (A3) Makes the unused underscore twin bucket `employee_documents` private
--      (`public = false`), guarded if present, without deleting buckets/objects
--      and without adding policies (leaving it unreachable).
--   2. (A4/A5 helper) Adds `public.is_direct_report(uuid)` (STABLE SECURITY
--      DEFINER, search_path = public, pg_temp, EXECUTE granted only to
--      authenticated and service_role) to check manager->direct-report
--      relationships inside RLS policies without recursion on `public.users`.
--   3. (A4) Adds `public.guard_attendance_employee_edit()` + trigger
--      `trg_guard_attendance_employee_edit` BEFORE INSERT OR UPDATE ON
--      `public.attendance` (SECURITY INVOKER so `postgres` / `service_role` /
--      SECURITY DEFINER writers like `auto_close_stale_attendance` continue to
--      bypass cleanly) and updates the attendance UPDATE/INSERT RLS policies so
--      employees can only check in for *now* (±15 min, Africa/Cairo date) and
--      check themselves out once (`check_out_time`, `overtime_minutes`,
--      `check_out_note`), while managers can edit direct reports and
--      super_admins can edit any row in their tenant.
--   4. (A5) Scopes `public.sales_logs` SELECT, UPDATE, and DELETE policies so
--      employees only see own rows (and edit/delete own pending rows), managers
--      only see own + direct reports' rows (and update/delete direct reports'
--      rows or own pending rows), and super_admins retain full tenant scope.
--
-- Apply only after owner review. Do NOT apply automatically to production.
-- Rollback file: supabase/rollback/20261213120000_security_attendance_sales_buckets.rollback.sql
-- Proof script:  supabase/tests/security_attendance_sales_buckets.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. A3 — Lock down unused underscore storage bucket `employee_documents`
--    (No deletes; no policies added -> completely unreachable to anon/authenticated)
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    UPDATE storage.buckets
       SET public = false
     WHERE id = 'employee_documents'
       AND public IS DISTINCT FROM false;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. Helper: `public.is_direct_report(p_employee_id uuid)`
--    Used by attendance and sales_logs RLS policies to avoid recursive subqueries
--    against `public.users`. Excludes self (`u.id <> auth.uid()`).
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_direct_report(p_employee_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS u
    WHERE u.id = p_employee_id
      AND auth.uid() IS NOT NULL
      AND u.id <> auth.uid()
      AND u.manager_id = auth.uid()
      AND u.tenant_id IS NOT NULL
      AND u.tenant_id = public.auth_tenant_id()
  );
$$;

REVOKE ALL ON FUNCTION public.is_direct_report(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_direct_report(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_direct_report(uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. A4 — Attendance self-edit guard & approver RLS policies
--
-- Note on trigger firing order:
--   PostgreSQL fires BEFORE row triggers in alphabetical order.
--   `trg_guard_attendance_employee_edit` ('g') runs BEFORE
--   `trg_set_attendance_tenant_id` ('s'). Therefore on INSERT, when
--   `NEW.tenant_id` is omitted/NULL, we populate `NEW.tenant_id := v_tenant`
--   and only reject when a non-null `NEW.tenant_id` differs from `v_tenant`.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_attendance_employee_edit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role            text;
  v_tenant          uuid;
  v_platform        boolean := false;
  v_expected_date   date;
  v_elapsed_minutes integer;
BEGIN
  -- Privileged database / SECURITY DEFINER owner / service_role bypass
  -- (keeps auto_close_stale_attendance and server-side service_role jobs working).
  IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
     OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false)
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Security violation: unauthenticated attendance writes are not allowed.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.role::text, u.tenant_id, COALESCE(u.is_platform_admin, false)
    INTO v_role, v_tenant, v_platform
  FROM public.users AS u
  WHERE u.id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security violation: no profile found for signed-in user.'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(v_platform, false) THEN
    RETURN NEW;
  END IF;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Security violation: user is not assigned to a company.'
      USING ERRCODE = '42501';
  END IF;

  -- Tenant integrity on INSERT / UPDATE
  IF TG_OP = 'INSERT' THEN
    IF NEW.tenant_id IS NULL THEN
      NEW.tenant_id := v_tenant;
    ELSIF NEW.tenant_id IS DISTINCT FROM v_tenant THEN
      RAISE EXCEPTION 'Security violation: attendance record must belong to your company.'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF OLD.tenant_id IS DISTINCT FROM v_tenant OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'Security violation: cannot move or edit attendance across companies.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Approver branch 1: Tenant super_admin may insert/update any employee row in their tenant
  IF v_role = 'super_admin' THEN
    IF NEW.user_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.users AS tu
      WHERE tu.id = NEW.user_id AND tu.tenant_id = v_tenant
    ) THEN
      RAISE EXCEPTION 'Security violation: target employee does not belong to your company.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Approver branch 2: Manager editing/inserting a direct report's attendance
  IF v_role = 'manager' THEN
    IF TG_OP = 'INSERT' AND NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM auth.uid() THEN
      IF NOT public.is_direct_report(NEW.user_id) THEN
        RAISE EXCEPTION 'Security violation: managers can only record attendance for their direct reports.'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    ELSIF TG_OP = 'UPDATE' AND OLD.user_id IS DISTINCT FROM auth.uid() THEN
      IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NOT public.is_direct_report(OLD.user_id) THEN
        RAISE EXCEPTION 'Security violation: managers can only modify attendance records of their direct reports.'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;
    -- Note: when a manager checks THEMSELVES in/out (user_id = auth.uid()),
    -- fall through to the strict self check-in / self check-out rules below.
  END IF;

  -- Self check-in (INSERT)
  IF TG_OP = 'INSERT' THEN
    IF NEW.user_id IS NULL THEN
      NEW.user_id := auth.uid();
    ELSIF NEW.user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Security violation: you can only check in for yourself.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.check_out_time IS NOT NULL THEN
      RAISE EXCEPTION 'Security violation: check-in cannot pre-populate check_out_time.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.check_in_time IS NULL THEN
      NEW.check_in_time := now();
    END IF;

    IF NEW.check_in_time < (now() - interval '15 minutes')
       OR NEW.check_in_time > (now() + interval '15 minutes')
    THEN
      RAISE EXCEPTION 'Security violation: check_in_time must be within 15 minutes of current server time.'
        USING ERRCODE = '42501';
    END IF;

    v_expected_date := (NEW.check_in_time AT TIME ZONE 'Africa/Cairo')::date;
    IF NEW.date IS NULL THEN
      NEW.date := v_expected_date;
    ELSIF NEW.date IS DISTINCT FROM v_expected_date THEN
      RAISE EXCEPTION 'Security violation: attendance date must match the Africa/Cairo date of check_in_time.'
        USING ERRCODE = '42501';
    END IF;

    IF COALESCE(NEW.overtime_minutes, 0) <> 0
       OR COALESCE(NEW.is_missing_checkout, false) <> false
       OR NEW.check_out_note IS NOT NULL
    THEN
      RAISE EXCEPTION 'Security violation: check-in cannot set check-out or overtime fields.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  -- Self check-out (UPDATE)
  IF OLD.user_id IS DISTINCT FROM auth.uid() OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Security violation: you can only check out your own attendance record.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.check_out_time IS NOT NULL THEN
    RAISE EXCEPTION 'Security violation: closed attendance sessions cannot be edited; contact your manager or HR admin.'
      USING ERRCODE = '42501';
  END IF;

  -- Every non-checkout column is immutable for self-updates
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.check_in_time IS DISTINCT FROM OLD.check_in_time
     OR NEW.date IS DISTINCT FROM OLD.date
     OR NEW.lat IS DISTINCT FROM OLD.lat
     OR NEW.lng IS DISTINCT FROM OLD.lng
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.is_remote IS DISTINCT FROM OLD.is_remote
     OR NEW.check_in_note IS DISTINCT FROM OLD.check_in_note
     OR NEW.is_missing_checkout IS DISTINCT FROM OLD.is_missing_checkout
  THEN
    RAISE EXCEPTION 'Security violation: employees cannot modify check-in time, date, location, or session flags.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.check_out_time IS NULL THEN
    RAISE EXCEPTION 'Security violation: check_out_time is required when checking out.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.check_out_time < OLD.check_in_time
     OR NEW.check_out_time > (now() + interval '5 minutes')
  THEN
    RAISE EXCEPTION 'Security violation: check_out_time must be between check_in_time and 5 minutes from current server time.'
      USING ERRCODE = '42501';
  END IF;

  v_elapsed_minutes := GREATEST(
    0,
    FLOOR(EXTRACT(EPOCH FROM (NEW.check_out_time - OLD.check_in_time)) / 60.0)::integer
  );

  IF COALESCE(NEW.overtime_minutes, 0) < 0
     OR COALESCE(NEW.overtime_minutes, 0) > v_elapsed_minutes
  THEN
    RAISE EXCEPTION 'Security violation: overtime_minutes must be between 0 and elapsed session minutes.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_attendance_employee_edit() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_attendance_employee_edit() FROM anon;
REVOKE ALL ON FUNCTION public.guard_attendance_employee_edit() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.guard_attendance_employee_edit() TO service_role;

DROP TRIGGER IF EXISTS trg_guard_attendance_employee_edit ON public.attendance;
CREATE TRIGGER trg_guard_attendance_employee_edit
  BEFORE INSERT OR UPDATE ON public.attendance
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_attendance_employee_edit();

-- Mirror direct-report manager approval in Attendance RLS policies
DROP POLICY IF EXISTS "Attendance: insert self or admin" ON public.attendance;
CREATE POLICY "Attendance: insert self or admin" ON public.attendance
  FOR INSERT
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Attendance: update self or admin" ON public.attendance;
DROP POLICY IF EXISTS "Attendance: update own check-out or approver" ON public.attendance;
CREATE POLICY "Attendance: update own check-out or approver" ON public.attendance
  FOR UPDATE
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  )
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 4. A5 — Scope `public.sales_logs` SELECT / UPDATE / DELETE to owner,
--         direct-report manager, and tenant super_admin
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Sales: select with tenant scope" ON public.sales_logs;
CREATE POLICY "Sales: select with tenant scope" ON public.sales_logs
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Sales: update by admin or self pending" ON public.sales_logs;
CREATE POLICY "Sales: update by admin or self pending" ON public.sales_logs
  FOR UPDATE
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'pending'
      )
    )
  )
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'pending'
      )
    )
  );

DROP POLICY IF EXISTS "Sales: delete by admin or self pending" ON public.sales_logs;
CREATE POLICY "Sales: delete by admin or self pending" ON public.sales_logs
  FOR DELETE
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'pending'
      )
    )
  );

-- ==============================================================================
-- HOW TO ROLL BACK
-- Run `supabase/rollback/20261213120000_security_attendance_sales_buckets.rollback.sql`
-- to remove `trg_guard_attendance_employee_edit`, restore the pre-PR-A
-- `attendance` and `sales_logs` policies, drop `guard_attendance_employee_edit()`
-- and `is_direct_report(uuid)`, and (if desired) restore `employee_documents`
-- `public = true`. Note: rolling back re-opens employee attendance self-edits
-- and company-wide `sales_logs` reads.
-- ==============================================================================
