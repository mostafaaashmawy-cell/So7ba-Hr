-- ==============================================================================
-- Drop screenshot-capture anon policies and lock privileged columns
--
-- Live-only policies (not created by any previous migration) let the anon role
-- SELECT an entire demo tenant. Authenticated employees can also UPDATE their
-- own public.users row, and the previous check_user_role_update() trigger only
-- mentioned role and tenant_id. That function was SECURITY DEFINER, so inside
-- it current_user is the owner (postgres) and its "bypass postgres" branch
-- returned immediately — the role/tenant guard never ran for API updates.
--
-- This migration:
--   1. Drops the 13 anon capture / seed-tenant SELECT policies (no row deletes).
--   2. Recreates the users guard as SECURITY INVOKER so it actually sees the
--      session role. postgres / service_role / superusers still bypass, which
--      keeps SECURITY DEFINER RPCs working (claim_activation_token,
--      create_tenant_and_bootstrap, admin_provision_employee, approve_shift_swap).
--   3. Adds a tenants guard so subscription_status, subscription_plan,
--      subscription_expires_at, max_employees (and legacy plan, if that column
--      exists) can be changed only by a platform admin.
--
-- Column grants are intentionally unchanged. Employees, tenant admins, and the
-- platform admin all connect as the `authenticated` role, so a column GRANT
-- cannot tell them apart. The triggers enforce the difference.
--
-- Apply (after review, NOT against an un-reviewed production console paste
-- until this PR is approved):
--   supabase db push
--   -- or paste this file into the SQL editor of a staging branch first.
--
-- Rollback: see the bottom of this file.
-- ==============================================================================

-- -----------------------------------------------------------------------------
-- 1. Anon capture / seed-tenant SELECT policies (live database only)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anon capture select advances"              ON public.advances;
DROP POLICY IF EXISTS "Anon capture select attendance"            ON public.attendance;
DROP POLICY IF EXISTS "Anon capture select depts"                 ON public.departments;
DROP POLICY IF EXISTS "Targets: allow anon select for seed tenant" ON public.employee_targets;
DROP POLICY IF EXISTS "Anon capture select evals"                 ON public.evaluations;
DROP POLICY IF EXISTS "Anon capture select adjustments"           ON public.financial_adjustments;
DROP POLICY IF EXISTS "KPI entries: allow anon select for seed tenant" ON public.kpi_entries;
DROP POLICY IF EXISTS "Anon capture select leaves"                ON public.leaves_permissions;
DROP POLICY IF EXISTS "Anon capture select sales"                 ON public.sales_logs;
DROP POLICY IF EXISTS "Anon capture select shifts"                ON public.shifts;
DROP POLICY IF EXISTS "Anon capture select audit"                 ON public.system_audit_logs;
DROP POLICY IF EXISTS "Anon capture select settings"              ON public.tenant_settings;
DROP POLICY IF EXISTS "Anon capture select users"                 ON public.users;

-- -----------------------------------------------------------------------------
-- 2. users: who may change which columns
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_check_user_role_update ON public.users;
DROP FUNCTION IF EXISTS public.check_user_role_update();

CREATE OR REPLACE FUNCTION public.check_user_role_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_tenant uuid;
  v_platform boolean := false;
  v_self_service text[] := ARRAY[
    'full_name',
    'full_name_ar',
    'full_name_en',
    'mobile',
    'address',
    'emergency_contact_phone',
    'emergency_contact_relation',
    'updated_at'
  ];
BEGIN
  -- SECURITY DEFINER RPCs (activation, provisioning, shift-swap approval)
  -- run as the function owner. Direct PostgREST calls run as `authenticated`
  -- and must be checked below. This function itself stays SECURITY INVOKER
  -- so current_user is the session role, not postgres.
  IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
     OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false)
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Security violation: unauthenticated profile updates are not allowed.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Security violation: user id cannot be changed.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.role::text, u.tenant_id, COALESCE(u.is_platform_admin, false)
    INTO v_role, v_tenant, v_platform
  FROM public.users AS u
  WHERE u.id = auth.uid();

  -- Platform owner may edit HR fields and the platform-admin flag.
  -- Reads the flag from the stored row (BEFORE trigger), not from NEW.
  IF COALESCE(v_platform, false) THEN
    RETURN NEW;
  END IF;

  -- Tenant super_admin manages HR fields inside their own company only.
  -- They cannot grant platform admin, and they cannot move a person to
  -- another company (activation RPCs do that as postgres).
  IF v_role = 'super_admin'
     AND v_tenant IS NOT NULL
     AND v_tenant IS NOT DISTINCT FROM OLD.tenant_id
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
     AND COALESCE(NEW.is_platform_admin, false) IS NOT DISTINCT FROM COALESCE(OLD.is_platform_admin, false)
  THEN
    RETURN NEW;
  END IF;

  IF v_role = 'super_admin' THEN
    RAISE EXCEPTION 'Security violation: tenant admins cannot change platform-admin status, move users between companies, or edit employees outside their company.'
      USING ERRCODE = '42501';
  END IF;

  -- Employees and managers may edit only their own contact fields.
  -- Every other column (role, salary, bank, national id, documents, …)
  -- is compared via jsonb so a newly added column is locked by default.
  IF auth.uid() IS DISTINCT FROM OLD.id
     OR (to_jsonb(OLD) - v_self_service) IS DISTINCT FROM (to_jsonb(NEW) - v_self_service)
  THEN
    RAISE EXCEPTION 'Security violation: you can only edit your own name, mobile, address, and emergency contact.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.check_user_role_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_user_role_update() FROM anon;
GRANT EXECUTE ON FUNCTION public.check_user_role_update() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_check_user_role_update ON public.users;
CREATE TRIGGER trg_check_user_role_update
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.check_user_role_update();

-- -----------------------------------------------------------------------------
-- 3. tenants: subscription and seat columns are platform-admin only
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_tenant_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_tenant uuid;
  v_platform boolean := false;
  v_locked text[] := ARRAY[
    'subscription_status',
    'subscription_plan',
    'subscription_expires_at',
    'max_employees',
    'plan'
  ];
  v_key text;
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
     OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false)
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Security violation: unauthenticated company updates are not allowed.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Security violation: tenant id cannot be changed.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.role::text, u.tenant_id, COALESCE(u.is_platform_admin, false)
    INTO v_role, v_tenant, v_platform
  FROM public.users AS u
  WHERE u.id = auth.uid();

  IF COALESCE(v_platform, false) THEN
    RETURN NEW;
  END IF;

  IF v_role IS DISTINCT FROM 'super_admin' OR v_tenant IS NULL OR v_tenant IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Security violation: only a tenant admin can update this company.'
      USING ERRCODE = '42501';
  END IF;

  -- `plan` is included so a leftover legacy column cannot be used as a side
  -- door. If the column is not on the table, the jsonb key is absent on both
  -- sides and the comparison does not fire.
  FOREACH v_key IN ARRAY v_locked LOOP
    IF to_jsonb(OLD) ? v_key
       AND (to_jsonb(NEW)->v_key) IS DISTINCT FROM (to_jsonb(OLD)->v_key)
    THEN
      RAISE EXCEPTION 'Security violation: subscription status, plan, expiry, and seat limit can only be changed by the platform admin.'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_tenant_privileged_columns() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_tenant_privileged_columns() FROM anon;
GRANT EXECUTE ON FUNCTION public.guard_tenant_privileged_columns() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_tenant_privileged_columns ON public.tenants;
CREATE TRIGGER trg_guard_tenant_privileged_columns
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_tenant_privileged_columns();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT EXECUTE ON FUNCTION public.check_user_role_update() TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.guard_tenant_privileged_columns() TO supabase_auth_admin;
  END IF;
END $$;

-- ==============================================================================
-- ROLLBACK (re-opens the employee self-update hole and the anon read hole;
-- do not apply unless this migration must be reverted)
--
-- DROP TRIGGER IF EXISTS trg_guard_tenant_privileged_columns ON public.tenants;
-- DROP FUNCTION IF EXISTS public.guard_tenant_privileged_columns();
-- DROP TRIGGER IF EXISTS trg_check_user_role_update ON public.users;
-- DROP FUNCTION IF EXISTS public.check_user_role_update();
--
-- CREATE OR REPLACE FUNCTION public.check_user_role_update()
-- RETURNS TRIGGER
-- LANGUAGE plpgsql
-- SECURITY INVOKER
-- SET search_path TO 'public', 'pg_temp'
-- AS $fn$
-- BEGIN
--     IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
--         IF current_user IN ('postgres', 'service_role') THEN
--             RETURN NEW;
--         END IF;
--         IF NOT EXISTS (
--             SELECT 1 FROM public.users
--             WHERE id = auth.uid()
--             AND role = 'super_admin'
--             AND tenant_id = OLD.tenant_id
--         ) THEN
--             RAISE EXCEPTION 'Security violation: Only an existing Super Admin of this tenant can modify user roles or tenant association.';
--         END IF;
--     END IF;
--     RETURN NEW;
-- END;
-- $fn$;
--
-- CREATE TRIGGER trg_check_user_role_update
--     BEFORE UPDATE ON public.users
--     FOR EACH ROW
--     EXECUTE FUNCTION public.check_user_role_update();
--
-- The 13 anon policies are intentionally NOT recreated here. Restoring them
-- makes the demo tenant readable with the public anon key. If a restore is
-- ever required, take the definitions from the 2026-12-05 security audit
-- (pg_policies dump) rather than from this file.
-- ==============================================================================
