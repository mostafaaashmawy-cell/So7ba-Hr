-- ==============================================================================
-- RLS policy cleanup + private employee-documents bucket
--
-- Permissive policies are OR'ed. The legacy "Tenant … Policy" set only checks
-- get_current_tenant_id() / get_current_user_role(), so any employee could
-- read and write every attendance, advances, and leaves_permissions row in
-- the company, and could read every coworker's full users row (salary, IBAN,
-- national id). The narrower auth_tenant_id() / auth_user_role() policies
-- already exist and stay in place. This migration drops only the legacy set.
--
-- It also:
--   1. Stops an employee from approving their own request. Managers and
--      super_admins of the same tenant still can. The guard is a BEFORE
--      INSERT OR UPDATE trigger (SECURITY INVOKER, search_path pinned), same
--      shape as check_user_role_update(). INSERT from an employee is forced
--      to user_id = auth.uid() and a pending status.
--   2. Makes storage bucket employee-documents private and replaces the
--      public / any-authenticated policies with tenant + role policies.
--      Path convention: <tenant_id>/<user_id>/<file>
--      Company logos use <tenant_id>/branding/<file> so every member of that
--      tenant can still read the logo. Objects that are not under a tenant
--      folder are not moved or deleted.
--   3. Adds list_tenant_directory() so an employee can see coworker names,
--      job titles, and departments without the sensitive columns.
--   4. Revokes EXECUTE on the unused reporting RPCs that return coworkers'
--      salaries to any caller, including anon.
--
-- Apply only after review. Do not paste this into production until the PR
-- is approved. Rollback is commented at the bottom of this file.
-- ==============================================================================

-- -----------------------------------------------------------------------------
-- 1. Drop the legacy permissive policies (no other table carries this set)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Tenant Adv Delete Policy" ON public.advances;
DROP POLICY IF EXISTS "Tenant Adv Insert Policy" ON public.advances;
DROP POLICY IF EXISTS "Tenant Adv Select Policy" ON public.advances;

DROP POLICY IF EXISTS "Tenant Delete Policy" ON public.attendance;
DROP POLICY IF EXISTS "Tenant Insert Policy" ON public.attendance;
DROP POLICY IF EXISTS "Tenant Select Policy" ON public.attendance;
DROP POLICY IF EXISTS "Tenant Update Policy" ON public.attendance;

DROP POLICY IF EXISTS "Tenant LP Delete Policy" ON public.leaves_permissions;
DROP POLICY IF EXISTS "Tenant LP Insert Policy" ON public.leaves_permissions;
DROP POLICY IF EXISTS "Tenant LP Select Policy" ON public.leaves_permissions;

DROP POLICY IF EXISTS "Users Tenant Select Policy" ON public.users;
DROP POLICY IF EXISTS "Users Tenant Update Policy" ON public.users;

-- -----------------------------------------------------------------------------
-- 2. Employee self-approval guard
--
-- shift_swap_target_in_requester_tenant() is SECURITY DEFINER only so this
-- INVOKER trigger can see the target's tenant. An employee cannot SELECT
-- that users row. It returns a boolean, not the tenant id.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_swap_target_in_requester_tenant(
  p_requester uuid,
  p_target uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS requester
    JOIN public.users AS target ON target.id = p_target
    WHERE requester.id = p_requester
      AND requester.tenant_id IS NOT NULL
      AND target.tenant_id = requester.tenant_id
      AND target.tenant_id = public.auth_tenant_id()
  );
$$;

REVOKE ALL ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid, uuid) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Employee self-approval guard
--
-- Runs as the session role (SECURITY INVOKER) so current_user is
-- `authenticated` for API calls and the function owner inside SECURITY
-- DEFINER RPCs (those still bypass, which keeps approve_shift_swap and the
-- other owner-level writers working).
--
-- Employees:
--   INSERT  — owner column must be auth.uid(); status is overwritten to the
--             table's pending value; reviewer / approver columns are cleared.
--   UPDATE  — status and the other approval columns cannot change, and the
--             row cannot be reassigned to another person or company.
-- Managers, tenant super_admins, and platform admins can still change status.
-- Every role is rejected when a shift-swap target is in another company.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_employee_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_tenant uuid;
  v_platform boolean := false;
  v_pending text;
  v_owner_key text;
  v_requester uuid;
  v_target uuid;
  v_locked text[] := ARRAY[
    'status',
    'approval_trail',
    'reviewed_by',
    'reviewed_at',
    'approved_by',
    'approved_at',
    'rejection_reason'
  ];
  v_clear text[] := ARRAY[
    'reviewed_by',
    'reviewed_at',
    'approved_by',
    'approved_at',
    'rejection_reason'
  ];
  v_key text;
  v_row jsonb;
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
     OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false)
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Security violation: unauthenticated request changes are not allowed.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.role::text, u.tenant_id, COALESCE(u.is_platform_admin, false)
    INTO v_role, v_tenant, v_platform
  FROM public.users AS u
  WHERE u.id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security violation: no profile for the signed-in user.'
      USING ERRCODE = '42501';
  END IF;

  -- Applies to employees, managers, and super_admins. A target in another
  -- company is rejected even when the caller is allowed to set status.
  IF TG_TABLE_NAME = 'shift_swap_requests' THEN
    v_requester := NULLIF(to_jsonb(NEW)->>'requester_id', '')::uuid;
    v_target := NULLIF(to_jsonb(NEW)->>'target_user_id', '')::uuid;
    IF v_requester IS NULL THEN
      v_requester := auth.uid();
    END IF;
    IF v_target IS NOT NULL
       AND NOT public.shift_swap_target_in_requester_tenant(v_requester, v_target)
    THEN
      RAISE EXCEPTION 'Security violation: a shift swap target must belong to the same company as the requester.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Approvers. A manager or super_admin may change status on a row in their
  -- tenant (RLS still has to allow the write). Platform admins follow the
  -- same bypass as the users / tenants column guards.
  IF COALESCE(v_platform, false) OR v_role IN ('manager', 'super_admin') THEN
    RETURN NEW;
  END IF;

  v_owner_key := CASE
    WHEN TG_TABLE_NAME = 'shift_swap_requests' THEN 'requester_id'
    ELSE 'user_id'
  END;
  v_pending := CASE
    WHEN TG_TABLE_NAME = 'shift_swap_requests' THEN 'pending_admin'
    ELSE 'pending'
  END;

  v_row := to_jsonb(NEW);

  IF v_row ? 'tenant_id' AND NULLIF(v_row->>'tenant_id', '') IS NOT NULL
     AND (v_row->>'tenant_id')::uuid IS DISTINCT FROM v_tenant
  THEN
    RAISE EXCEPTION 'Security violation: requests must stay inside your company.'
      USING ERRCODE = '42501';
  END IF;

  IF v_row ? v_owner_key THEN
    IF NULLIF(v_row->>v_owner_key, '') IS NULL THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object(v_owner_key, auth.uid()));
      v_row := to_jsonb(NEW);
    ELSIF (v_row->>v_owner_key)::uuid IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Security violation: you can only submit requests for yourself.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_row ? 'status' THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object('status', v_pending));
    END IF;
    FOREACH v_key IN ARRAY v_clear LOOP
      IF to_jsonb(NEW) ? v_key THEN
        -- NULL::text gives jsonb null. An untyped NULL is rejected as unknown.
        NEW := jsonb_populate_record(NEW, jsonb_build_object(v_key, NULL::text));
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;

  FOREACH v_key IN ARRAY v_locked LOOP
    IF to_jsonb(OLD) ? v_key
       AND (to_jsonb(NEW)->v_key) IS DISTINCT FROM (to_jsonb(OLD)->v_key)
    THEN
      RAISE EXCEPTION 'Security violation: only a manager or super admin can change approval fields.'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF to_jsonb(OLD) ? v_owner_key
     AND (to_jsonb(NEW)->v_owner_key) IS DISTINCT FROM (to_jsonb(OLD)->v_owner_key)
  THEN
    RAISE EXCEPTION 'Security violation: you cannot reassign this request.'
      USING ERRCODE = '42501';
  END IF;

  IF to_jsonb(OLD) ? 'tenant_id'
     AND (to_jsonb(NEW)->'tenant_id') IS DISTINCT FROM (to_jsonb(OLD)->'tenant_id')
  THEN
    RAISE EXCEPTION 'Security violation: you cannot move this request to another company.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- Trigger execution does not re-check EXECUTE for the session role. The
-- migration role owns the function and creates the triggers. Do not grant
-- this function to authenticated or supabase_auth_admin.
REVOKE ALL ON FUNCTION public.guard_employee_self_approval() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_employee_self_approval() FROM anon;
REVOKE ALL ON FUNCTION public.guard_employee_self_approval() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.guard_employee_self_approval() TO service_role;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'leaves_permissions',
    'advances',
    'sales_logs',
    'shift_swap_requests',
    'financial_adjustments'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.%I', v_table);
    EXECUTE format(
      'CREATE TRIGGER trg_guard_employee_self_approval
         BEFORE INSERT OR UPDATE ON public.%I
         FOR EACH ROW
         EXECUTE FUNCTION public.guard_employee_self_approval()',
      v_table
    );
  END LOOP;
END $$;

-- INSERT policies: an employee row must be pending and owned by them.
-- Managers and super_admins keep the previous scope. The trigger forces the
-- pending status; WITH CHECK rejects an employee row that is still not pending.
DROP POLICY IF EXISTS "Advances: insert by same tenant" ON public.advances;
CREATE POLICY "Advances: insert by same tenant" ON public.advances
  FOR INSERT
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

DROP POLICY IF EXISTS "Sales: insert by same tenant" ON public.sales_logs;
CREATE POLICY "Sales: insert by same tenant" ON public.sales_logs
  FOR INSERT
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

DROP POLICY IF EXISTS "Leaves: insert self or admin" ON public.leaves_permissions;
CREATE POLICY "Leaves: insert self or admin" ON public.leaves_permissions
  FOR INSERT
  WITH CHECK (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        user_id = (SELECT auth.uid())
        AND (
          (SELECT public.auth_user_role()) = 'manager'
          OR status = 'pending'
        )
      )
    )
  );

-- Employees may still edit a pending sales or leave row (notes, date).
-- The new row must still be pending. Approvers are not limited here.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sales_logs'
      AND policyname = 'Sales: update by admin or self pending'
  ) THEN
    ALTER POLICY "Sales: update by admin or self pending" ON public.sales_logs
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
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'leaves_permissions'
      AND policyname = 'Leaves: update by manager or admin'
  ) THEN
    ALTER POLICY "Leaves: update by manager or admin" ON public.leaves_permissions
      WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (
          (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
          OR (
            user_id = (SELECT auth.uid())
            AND status = 'pending'
            AND reviewed_by IS NULL
            AND reviewed_at IS NULL
          )
        )
      );
  END IF;
END $$;

DROP POLICY IF EXISTS "SwapReqs: employees can create" ON public.shift_swap_requests;
CREATE POLICY "SwapReqs: employees can create" ON public.shift_swap_requests
  FOR INSERT
  WITH CHECK (
    requester_id = (SELECT auth.uid())
    AND tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
      OR status = 'pending_admin'
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Coworker directory (safe columns only)
--
-- After "Users Tenant Select Policy" is gone, an employee can read only their
-- own users row (plus managers / super_admins, who keep the scoped policy).
-- Shift swap, leave notifications, and the employee evaluations view need a
-- name, job title, role, department, manager, and shift — never salary, bank,
-- national id, or document URLs. There is no avatar column on public.users;
-- id_photo_url is an identity document and is not returned.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_tenant_directory()
RETURNS TABLE (
  id uuid,
  full_name text,
  full_name_ar text,
  full_name_en text,
  job_title text,
  role text,
  department_id uuid,
  department_name text,
  manager_id uuid,
  shift_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    u.id,
    u.full_name,
    u.full_name_ar,
    u.full_name_en,
    u.job_title,
    u.role::text,
    u.department_id,
    d.name,
    u.manager_id,
    u.shift_id
  FROM public.users AS u
  LEFT JOIN public.departments AS d
    ON d.id = u.department_id
   AND d.tenant_id = u.tenant_id
  WHERE auth.uid() IS NOT NULL
    AND public.auth_tenant_id() IS NOT NULL
    AND u.tenant_id = public.auth_tenant_id();
$$;

REVOKE ALL ON FUNCTION public.list_tenant_directory() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_tenant_directory() FROM anon;
GRANT EXECUTE ON FUNCTION public.list_tenant_directory() TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. employee-documents becomes a private bucket
--
-- Live objects on 2026-12-05 (2 files, both company logos at the bucket root,
-- not <tenant_id>/<user_id>/<file>). This migration does not move or delete
-- them. They will not match the new policies; re-upload from Company settings
-- or move them by hand to <tenant_id>/branding/ and point logo_url at that path.
--   tenant-ee8bd58c-26c6-4c36-a6dc-70672ad249b1-1791719559633.jpg
--   tenant-bef06e48-f366-48e3-a43e-3df01aa6b633-1794597318655.jpg
-- -----------------------------------------------------------------------------
UPDATE storage.buckets
SET public = false
WHERE id = 'employee-documents';

DROP POLICY IF EXISTS "Employee Docs: public read" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: authenticated read" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: authenticated upload" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: authenticated update" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: super_admin delete" ON storage.objects;

DROP POLICY IF EXISTS "Employee Docs: read own folder or tenant managers" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: upload own folder or super_admin" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: super_admin update" ON storage.objects;
DROP POLICY IF EXISTS "Employee Docs: super_admin delete scoped" ON storage.objects;

-- Owner reads their folder. Manager and super_admin read the whole tenant
-- folder. Every member of the tenant can read <tenant_id>/branding/ (logo).
CREATE POLICY "Employee Docs: read own folder or tenant managers"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'employee-documents'
    AND lower((storage.foldername(name))[1]) = lower((SELECT public.auth_tenant_id())::text)
    AND (
      lower((storage.foldername(name))[2]) = lower((SELECT auth.uid())::text)
      OR (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
      OR lower((storage.foldername(name))[2]) = 'branding'
    )
  );

-- Owner uploads only into their own folder. A tenant super_admin also uploads
-- into another employee's folder (HR vault) and into branding/ (company logo).
CREATE POLICY "Employee Docs: upload own folder or super_admin"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'employee-documents'
    AND lower((storage.foldername(name))[1]) = lower((SELECT public.auth_tenant_id())::text)
    AND (storage.foldername(name))[2] IS NOT NULL
    AND (storage.foldername(name))[2] NOT IN ('.', '..')
    AND (
      lower((storage.foldername(name))[2]) = lower((SELECT auth.uid())::text)
      OR (SELECT public.auth_user_role()) = 'super_admin'
    )
  );

CREATE POLICY "Employee Docs: super_admin update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'employee-documents'
    AND (SELECT public.auth_user_role()) = 'super_admin'
    AND lower((storage.foldername(name))[1]) = lower((SELECT public.auth_tenant_id())::text)
  )
  WITH CHECK (
    bucket_id = 'employee-documents'
    AND (SELECT public.auth_user_role()) = 'super_admin'
    AND lower((storage.foldername(name))[1]) = lower((SELECT public.auth_tenant_id())::text)
  );

CREATE POLICY "Employee Docs: super_admin delete scoped"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'employee-documents'
    AND (SELECT public.auth_user_role()) = 'super_admin'
    AND lower((storage.foldername(name))[1]) = lower((SELECT public.auth_tenant_id())::text)
  );

-- -----------------------------------------------------------------------------
-- 5. Reporting RPCs that return coworker salaries are not used by the app.
--    Live signatures differ from 20261008_security_hardening.sql
--    (get_employee_info is (uuid, text) in production, (uuid) in that file).
--    Revoke every overload that exists, then leave EXECUTE with service_role.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS func
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'get_employee_info',
        'get_leaves_summary',
        'get_attendance_summary'
      )
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      r.func
    );
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.func);
  END LOOP;
END $$;

-- ==============================================================================
-- ROLLBACK (re-opens the company-wide employee read/write hole and the public
-- document bucket; do not apply unless this migration must be reverted)
--
-- DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.leaves_permissions;
-- DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.advances;
-- DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.sales_logs;
-- DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.shift_swap_requests;
-- DROP TRIGGER IF EXISTS trg_guard_employee_self_approval ON public.financial_adjustments;
-- DROP FUNCTION IF EXISTS public.guard_employee_self_approval();
-- DROP FUNCTION IF EXISTS public.shift_swap_target_in_requester_tenant(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.list_tenant_directory();
--
-- The salary RPCs are re-opened to anon in the PR rollback. Do not restore
-- those grants unless this migration is being fully reverted.
--
-- DROP POLICY IF EXISTS "Employee Docs: read own folder or tenant managers" ON storage.objects;
-- DROP POLICY IF EXISTS "Employee Docs: upload own folder or super_admin" ON storage.objects;
-- DROP POLICY IF EXISTS "Employee Docs: super_admin update" ON storage.objects;
-- DROP POLICY IF EXISTS "Employee Docs: super_admin delete scoped" ON storage.objects;
-- UPDATE storage.buckets SET public = true WHERE id = 'employee-documents';
-- CREATE POLICY "Employee Docs: public read" ON storage.objects
--   FOR SELECT USING (bucket_id = 'employee-documents');
-- CREATE POLICY "Employee Docs: authenticated read" ON storage.objects
--   FOR SELECT USING (bucket_id = 'employee-documents' AND auth.role() = 'authenticated');
-- CREATE POLICY "Employee Docs: authenticated upload" ON storage.objects
--   FOR INSERT WITH CHECK (bucket_id = 'employee-documents' AND auth.role() = 'authenticated');
-- CREATE POLICY "Employee Docs: authenticated update" ON storage.objects
--   FOR UPDATE USING (bucket_id = 'employee-documents' AND auth.role() = 'authenticated');
-- CREATE POLICY "Employee Docs: super_admin delete" ON storage.objects
--   FOR DELETE USING (bucket_id = 'employee-documents' AND auth.role() = 'authenticated');
--
-- The previous INSERT / UPDATE expressions for advances, sales_logs,
-- leaves_permissions, and shift_swap_requests are restored in the PR rollback
-- block together with the 12 legacy policies. Restoring those policies lets
-- every employee read coworkers' salary, IBAN, and national id.
-- ==============================================================================
