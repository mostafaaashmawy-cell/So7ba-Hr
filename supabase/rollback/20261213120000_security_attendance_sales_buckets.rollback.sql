-- ==============================================================================
-- Rollback for: 20261213120000_security_attendance_sales_buckets.sql
--
-- WARNING: Applying this rollback re-opens:
--   1. Employee self-editing of arbitrary columns on own `public.attendance` rows.
--   2. Company-wide `public.sales_logs` SELECT for all employees and tenant-wide
--      manager UPDATE/DELETE on non-report sales rows.
--   3. `public = true` on the unused `employee_documents` (underscore) bucket.
--
-- Only run this script if PR A's database migration must be reverted.
-- ==============================================================================

BEGIN;

-- 1. Remove attendance self-edit trigger & function
DROP TRIGGER IF EXISTS trg_guard_attendance_employee_edit ON public.attendance;
DROP FUNCTION IF EXISTS public.guard_attendance_employee_edit();

-- 2. Restore pre-PR-A `public.attendance` policies (from 20260823 + 20261008)
DROP POLICY IF EXISTS "Attendance: update own check-out or approver" ON public.attendance;
DROP POLICY IF EXISTS "Attendance: update self or admin" ON public.attendance;
CREATE POLICY "Attendance: update self or admin" ON public.attendance
  FOR UPDATE
  USING (
    tenant_id = public.auth_tenant_id()
    AND (
      user_id = auth.uid()
      OR public.auth_user_role() = 'super_admin'
    )
  )
  WITH CHECK (
    tenant_id = public.auth_tenant_id()
    AND (
      user_id = auth.uid()
      OR public.auth_user_role() = 'super_admin'
    )
  );

DROP POLICY IF EXISTS "Attendance: insert self or admin" ON public.attendance;
CREATE POLICY "Attendance: insert self or admin" ON public.attendance
  FOR INSERT
  WITH CHECK (
    tenant_id = public.auth_tenant_id()
    AND (
      user_id = auth.uid()
      OR public.auth_user_role() = 'super_admin'
    )
  );

-- 3. Restore pre-PR-A `public.sales_logs` policies (from 20260823 + 20261206)
DROP POLICY IF EXISTS "Sales: select with tenant scope" ON public.sales_logs;
CREATE POLICY "Sales: select with tenant scope" ON public.sales_logs
  FOR SELECT
  USING (tenant_id = public.auth_tenant_id());

DROP POLICY IF EXISTS "Sales: update by admin or self pending" ON public.sales_logs;
CREATE POLICY "Sales: update by admin or self pending" ON public.sales_logs
  FOR UPDATE
  USING (
    tenant_id = public.auth_tenant_id()
    AND (
      public.auth_user_role() IN ('manager', 'super_admin')
      OR (user_id = auth.uid() AND status = 'pending')
    )
  )
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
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
    tenant_id = public.auth_tenant_id()
    AND (
      public.auth_user_role() IN ('manager', 'super_admin')
      OR (user_id = auth.uid() AND status = 'pending')
    )
  );

-- 4. Drop direct-report helper (only if no later policy/function depends on it)
DROP FUNCTION IF EXISTS public.is_direct_report(uuid);

-- 5. Restore previous public flag on unused underscore bucket `employee_documents`
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    UPDATE storage.buckets
       SET public = true
     WHERE id = 'employee_documents';
  END IF;
END $$;

COMMIT;
