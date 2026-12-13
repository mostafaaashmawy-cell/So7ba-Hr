-- ==============================================================================
-- Proof script for 20261213120000_security_attendance_sales_buckets.sql (PR A)
--
-- Run ONLY against a LOCAL or STAGING database after applying the migration.
-- NEVER run against production (uzlzukfrvnwkbvwdcusz).
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/security_attendance_sales_buckets.sql
--
-- All throwaway fixtures and mutations execute inside BEGIN ... ROLLBACK.
-- ==============================================================================

BEGIN;

CREATE TEMP TABLE pra_assert_failures (
  check_name text PRIMARY KEY,
  detail text
);

GRANT ALL ON TABLE pra_assert_failures TO authenticated, anon, service_role;

CREATE OR REPLACE FUNCTION pg_temp.switch_jwt(p_sub uuid, p_role text DEFAULT 'authenticated')
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_sub::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', p_sub, 'role', p_role)::text,
    true
  );
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.expect_denied(p_name text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_count int := 0;
BEGIN
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      INSERT INTO pra_assert_failures VALUES (p_name, 'unexpectedly affected ' || v_count || ' row(s)');
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE = '42501' OR SQLERRM LIKE 'Security violation:%' THEN
        NULL;
      ELSE
        INSERT INTO pra_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
      END IF;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.expect_ok(p_name text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_count int := 0;
BEGIN
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      INSERT INTO pra_assert_failures VALUES (p_name, 'statement affected 0 rows');
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      INSERT INTO pra_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.expect_count(p_name text, p_sql text, p_expected int)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_actual int := -1;
BEGIN
  BEGIN
    EXECUTE p_sql INTO v_actual;
    IF v_actual IS DISTINCT FROM p_expected THEN
      INSERT INTO pra_assert_failures
      VALUES (p_name, format('expected %s row(s), got %s', p_expected, v_actual));
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      INSERT INTO pra_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
  END;
END;
$$;

GRANT EXECUTE ON FUNCTION pg_temp.switch_jwt(uuid, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.expect_denied(text, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.expect_ok(text, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.expect_count(text, text, int) TO authenticated, anon, service_role;

-- ------------------------------------------------------------------------------
-- Fixtures (throwaway UUIDs; rolled back at end of script)
--   Tenant A:
--     v_emp_1  (employee, reports to v_mgr_1)
--     v_emp_2  (employee, reports to nobody / non-report of v_mgr_1)
--     v_mgr_1  (manager of v_emp_1)
--     v_admin_a (super_admin of Tenant A)
--   Tenant B:
--     v_admin_b (super_admin of Tenant B)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_a uuid := 'aaaa0001-0000-0000-0000-000000000001';
  v_tenant_b uuid := 'bbbb0002-0000-0000-0000-000000000002';
  v_emp_1    uuid := '10000000-0000-0000-0000-000000000001';
  v_emp_2    uuid := '10000000-0000-0000-0000-000000000002';
  v_mgr_1    uuid := '20000000-0000-0000-0000-000000000001';
  v_admin_a  uuid := '30000000-0000-0000-0000-000000000001';
  v_admin_b  uuid := '30000000-0000-0000-0000-000000000002';
BEGIN
  INSERT INTO public.tenants (id, name, subscription_status, subscription_plan, max_employees)
  VALUES
    (v_tenant_a, 'PR-A Test Tenant A', 'active', 'annual', 50),
    (v_tenant_b, 'PR-A Test Tenant B', 'active', 'monthly', 20);

  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  VALUES
    ('00000000-0000-0000-0000-000000000000', v_emp_1, 'authenticated', 'authenticated',
     'pra-emp1@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_emp_2, 'authenticated', 'authenticated',
     'pra-emp2@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_mgr_1, 'authenticated', 'authenticated',
     'pra-mgr1@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_admin_a, 'authenticated', 'authenticated',
     'pra-admina@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_admin_b, 'authenticated', 'authenticated',
     'pra-adminb@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'manager', full_name = 'Manager One', is_platform_admin = false
   WHERE id = v_mgr_1;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Employee One', manager_id = v_mgr_1, is_platform_admin = false
   WHERE id = v_emp_1;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Employee Two', manager_id = NULL, is_platform_admin = false
   WHERE id = v_emp_2;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'super_admin', full_name = 'Admin A', is_platform_admin = false
   WHERE id = v_admin_a;

  UPDATE public.users
     SET tenant_id = v_tenant_b, role = 'super_admin', full_name = 'Admin B', is_platform_admin = false
   WHERE id = v_admin_b;

  -- Seed attendance fixtures (including a stale 24h-old unclosed session for auto_close_stale_attendance)
  INSERT INTO public.attendance (id, tenant_id, user_id, check_in_time, check_out_time, date, lat, lng)
  VALUES
    ('a0000000-0000-0000-0000-000000000002', v_tenant_a, v_emp_2,
     now() - interval '2 hours', NULL, ((now() - interval '2 hours') AT TIME ZONE 'Africa/Cairo')::date, 30.04, 31.23),
    ('a0000000-0000-0000-0000-000000000003', v_tenant_a, v_emp_1,
     now() - interval '25 hours', NULL, ((now() - interval '25 hours') AT TIME ZONE 'Africa/Cairo')::date, 30.04, 31.23),
    ('a0000000-0000-0000-0000-000000000004', v_tenant_b, v_admin_b,
     now() - interval '1 hour', NULL, ((now() - interval '1 hour') AT TIME ZONE 'Africa/Cairo')::date, 30.04, 31.23);

  -- Seed sales_logs fixtures
  INSERT INTO public.sales_logs (id, tenant_id, user_id, client_name, deal_value, commission_earned, status, date)
  VALUES
    ('c0000000-0000-0000-0000-000000000001', v_tenant_a, v_emp_1, 'Client Emp1', 10000, 500, 'pending', CURRENT_DATE),
    ('c0000000-0000-0000-0000-000000000002', v_tenant_a, v_emp_2, 'Client Emp2', 20000, 1000, 'pending', CURRENT_DATE),
    ('c0000000-0000-0000-0000-000000000003', v_tenant_a, v_mgr_1, 'Client Mgr1', 15000, 750, 'pending', CURRENT_DATE),
    ('c0000000-0000-0000-0000-000000000004', v_tenant_b, v_admin_b, 'Client TenantB', 30000, 1500, 'approved', CURRENT_DATE);

  -- Seed throwaway storage.objects rows in `employee-documents` to verify folder policies
  IF to_regclass('storage.objects') IS NOT NULL AND EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'employee-documents') THEN
    INSERT INTO storage.objects (id, bucket_id, name, owner)
    VALUES
      ('d0000000-0000-0000-0000-000000000001', 'employee-documents', v_tenant_a::text || '/' || v_emp_1::text || '/id.pdf', v_emp_1),
      ('d0000000-0000-0000-0000-000000000002', 'employee-documents', v_tenant_a::text || '/' || v_emp_2::text || '/id.pdf', v_emp_2),
      ('d0000000-0000-0000-0000-000000000003', 'employee-documents', v_tenant_a::text || '/branding/logo.png', v_admin_a),
      ('d0000000-0000-0000-0000-000000000004', 'employee-documents', v_tenant_b::text || '/' || v_admin_b::text || '/id.pdf', v_admin_b);
  END IF;

  -- A3 assertion: if `employee_documents` (underscore) exists, it must be private (`public = false`)
  IF to_regclass('storage.buckets') IS NOT NULL AND EXISTS (
    SELECT 1 FROM storage.buckets WHERE id = 'employee_documents' AND public IS DISTINCT FROM false
  ) THEN
    INSERT INTO pra_assert_failures VALUES ('A3 underscore bucket is private', 'employee_documents.public is still true');
  END IF;
END $$;

-- ==============================================================================
-- PART 1: A3 Storage Object Visibility Checks
-- ==============================================================================

-- 1a. anon reads nothing from employee-documents
RESET ROLE;
SELECT pg_temp.switch_jwt(NULL, 'anon');
SET LOCAL ROLE anon;
SELECT pg_temp.expect_count(
  'A3 anon reads 0 objects from employee-documents',
  $q$SELECT count(*)::int FROM storage.objects
     WHERE id IN (
       'd0000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-000000000002',
       'd0000000-0000-0000-0000-000000000003',
       'd0000000-0000-0000-0000-000000000004'
     )$q$,
  0
);

-- 1b. Employee 1 reads own folder + company branding (2 objects), NOT Emp 2 or Tenant B
RESET ROLE;
SELECT pg_temp.switch_jwt('10000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_count(
  'A3 employee reads own folder + tenant branding only',
  $q$SELECT count(*)::int FROM storage.objects
     WHERE id IN (
       'd0000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-000000000002',
       'd0000000-0000-0000-0000-000000000003',
       'd0000000-0000-0000-0000-000000000004'
     )$q$,
  2
);

-- 1c. Manager / super_admin reads all Tenant A folders (3 objects), NOT Tenant B
RESET ROLE;
SELECT pg_temp.switch_jwt('20000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_count(
  'A3 manager reads tenant folder + branding, not other tenant',
  $q$SELECT count(*)::int FROM storage.objects
     WHERE id IN (
       'd0000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-000000000002',
       'd0000000-0000-0000-0000-000000000003',
       'd0000000-0000-0000-0000-000000000004'
     )$q$,
  3
);

-- ==============================================================================
-- PART 2: A4 Attendance Self-Edit & Approver Checks
-- ==============================================================================

-- Switch to Employee 1
RESET ROLE;
SELECT pg_temp.switch_jwt('10000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

-- 2a. auto_close_stale_attendance called by employee closes their stale 25h session
DO $$
DECLARE
  v_closed int;
BEGIN
  v_closed := public.auto_close_stale_attendance('10000000-0000-0000-0000-000000000001'::uuid);
  IF v_closed < 1 THEN
    INSERT INTO pra_assert_failures
    VALUES ('A4 auto_close_stale_attendance as employee', 'expected stale session to close, got ' || COALESCE(v_closed::text, 'null'));
  END IF;
END $$;

-- 2b. Employee backdates a check-in by 3 hours -> REJECTED
SELECT pg_temp.expect_denied(
  'A4 employee backdating check-in 3h rejected',
  $q$INSERT INTO public.attendance (user_id, tenant_id, check_in_time, date, lat, lng)
     VALUES (
       '10000000-0000-0000-0000-000000000001',
       'aaaa0001-0000-0000-0000-000000000001',
       now() - interval '3 hours',
       ((now() - interval '3 hours') AT TIME ZONE 'Africa/Cairo')::date,
       30.04, 31.23
     )$q$
);

-- 2c. Employee checks in for *now* -> OK
SELECT pg_temp.expect_ok(
  'A4 employee valid check-in for now succeeds',
  $q$INSERT INTO public.attendance (id, user_id, tenant_id, check_in_time, date, lat, lng)
     VALUES (
       'a0000000-0000-0000-0000-000000000001',
       '10000000-0000-0000-0000-000000000001',
       'aaaa0001-0000-0000-0000-000000000001',
       now() - interval '2 minutes',
       ((now() - interval '2 minutes') AT TIME ZONE 'Africa/Cairo')::date,
       30.04, 31.23
     )$q$
);

-- 2d. Employee edits own check_in_time -> REJECTED
SELECT pg_temp.expect_denied(
  'A4 employee editing own check_in_time rejected',
  $q$UPDATE public.attendance
        SET check_in_time = now() - interval '4 hours'
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);

-- 2e. Employee sets check_out_time in the future (+2 hours) or before check_in_time -> REJECTED
SELECT pg_temp.expect_denied(
  'A4 employee future check_out_time rejected',
  $q$UPDATE public.attendance
        SET check_out_time = now() + interval '2 hours'
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);
SELECT pg_temp.expect_denied(
  'A4 employee check_out_time before check_in_time rejected',
  $q$UPDATE public.attendance
        SET check_out_time = now() - interval '10 minutes'
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);

-- 2f. Employee inflates overtime_minutes above elapsed minutes -> REJECTED
SELECT pg_temp.expect_denied(
  'A4 employee inflated overtime_minutes rejected',
  $q$UPDATE public.attendance
        SET check_out_time = now(), overtime_minutes = 300
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);

-- 2g. Employee edits a colleague's row -> REJECTED
SELECT pg_temp.expect_denied(
  'A4 employee editing colleague attendance rejected',
  $q$UPDATE public.attendance
        SET check_out_time = now()
      WHERE id = 'a0000000-0000-0000-0000-000000000002'$q$
);

-- 2h. Employee checks out normally -> OK; second edit after check-out -> REJECTED
SELECT pg_temp.expect_ok(
  'A4 employee normal check-out succeeds',
  $q$UPDATE public.attendance
        SET check_out_time = now(), overtime_minutes = 0
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);
SELECT pg_temp.expect_denied(
  'A4 employee re-editing already checked-out row rejected',
  $q$UPDATE public.attendance
        SET check_out_time = now()
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);

-- 2i. Manager edits direct report (Emp 1) -> OK; edits non-report (Emp 2) -> REJECTED; cross-tenant -> REJECTED
RESET ROLE;
SELECT pg_temp.switch_jwt('20000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_ok(
  'A4 manager editing direct report attendance succeeds',
  $q$UPDATE public.attendance
        SET check_in_note = 'Adjusted by direct manager', overtime_minutes = 30
      WHERE id = 'a0000000-0000-0000-0000-000000000001'$q$
);
SELECT pg_temp.expect_denied(
  'A4 manager editing non-report attendance rejected',
  $q$UPDATE public.attendance
        SET check_in_note = 'Unauthorized manager edit'
      WHERE id = 'a0000000-0000-0000-0000-000000000002'$q$
);
SELECT pg_temp.expect_denied(
  'A4 manager cross-tenant attendance edit rejected',
  $q$UPDATE public.attendance
        SET check_in_note = 'Cross tenant'
      WHERE id = 'a0000000-0000-0000-0000-000000000004'$q$
);

-- Manager tenant-level auto_close_stale_attendance call does not raise
DO $$
BEGIN
  PERFORM public.auto_close_stale_attendance(NULL, 'aaaa0001-0000-0000-0000-000000000001'::uuid);
EXCEPTION
  WHEN OTHERS THEN
    INSERT INTO pra_assert_failures
    VALUES ('A4 auto_close_stale_attendance as manager', SQLSTATE || ' ' || SQLERRM);
END $$;

-- 2j. Tenant A super_admin edits non-report inside Tenant A -> OK; cross-tenant -> REJECTED
RESET ROLE;
SELECT pg_temp.switch_jwt('30000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_ok(
  'A4 super_admin editing any company attendance succeeds',
  $q$UPDATE public.attendance
        SET check_in_note = 'HR admin correction'
      WHERE id = 'a0000000-0000-0000-0000-000000000002'$q$
);
SELECT pg_temp.expect_denied(
  'A4 super_admin cross-tenant attendance edit rejected',
  $q$UPDATE public.attendance
        SET check_in_note = 'Cross tenant admin'
      WHERE id = 'a0000000-0000-0000-0000-000000000004'$q$
);

-- 2k. service_role bypasses trigger cleanly
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.expect_ok(
  'A4 service_role backdated attendance edit succeeds',
  $q$UPDATE public.attendance
        SET check_in_time = now() - interval '6 hours', check_in_note = 'service_role job'
      WHERE id = 'a0000000-0000-0000-0000-000000000002'$q$
);

-- ==============================================================================
-- PART 3: A5 `sales_logs` Team Visibility & Mutation Scoping Checks
-- ==============================================================================

-- 3a. Employee 1 sees ONLY own sale (1 row), cannot update Emp 2's sale
RESET ROLE;
SELECT pg_temp.switch_jwt('10000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_count(
  'A5 employee reads own sales_logs only (1 row)',
  $q$SELECT count(*)::int FROM public.sales_logs
     WHERE id IN (
       'c0000000-0000-0000-0000-000000000001',
       'c0000000-0000-0000-0000-000000000002',
       'c0000000-0000-0000-0000-000000000003',
       'c0000000-0000-0000-0000-000000000004'
     )$q$,
  1
);
SELECT pg_temp.expect_ok(
  'A5 employee can edit own pending sale client_name',
  $q$UPDATE public.sales_logs
        SET client_name = 'Client Emp1 Updated'
      WHERE id = 'c0000000-0000-0000-0000-000000000001'$q$
);
SELECT pg_temp.expect_denied(
  'A5 employee cannot self-approve own sale',
  $q$UPDATE public.sales_logs
        SET status = 'approved'
      WHERE id = 'c0000000-0000-0000-0000-000000000001'$q$
);

-- 3b. Manager 1 sees own + direct report Emp 1 (2 rows), NOT Emp 2 or Tenant B
RESET ROLE;
SELECT pg_temp.switch_jwt('20000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_count(
  'A5 manager reads own + direct report sales_logs only (2 rows)',
  $q$SELECT count(*)::int FROM public.sales_logs
     WHERE id IN (
       'c0000000-0000-0000-0000-000000000001',
       'c0000000-0000-0000-0000-000000000002',
       'c0000000-0000-0000-0000-000000000003',
       'c0000000-0000-0000-0000-000000000004'
     )$q$,
  2
);
SELECT pg_temp.expect_ok(
  'A5 manager approves direct report sale',
  $q$UPDATE public.sales_logs
        SET status = 'approved'
      WHERE id = 'c0000000-0000-0000-0000-000000000001'$q$
);
SELECT pg_temp.expect_denied(
  'A5 manager cannot approve non-report sale',
  $q$UPDATE public.sales_logs
        SET status = 'approved'
      WHERE id = 'c0000000-0000-0000-0000-000000000002'$q$
);
SELECT pg_temp.expect_denied(
  'A5 manager cannot delete non-report sale',
  $q$DELETE FROM public.sales_logs
      WHERE id = 'c0000000-0000-0000-0000-000000000002'$q$
);
SELECT pg_temp.expect_denied(
  'A5 manager cannot self-approve own sale',
  $q$UPDATE public.sales_logs
        SET status = 'approved'
      WHERE id = 'c0000000-0000-0000-0000-000000000003'$q$
);

-- 3c. Tenant A super_admin sees all 3 Tenant A sales (NOT Tenant B) and can approve any in Tenant A
RESET ROLE;
SELECT pg_temp.switch_jwt('30000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_count(
  'A5 super_admin reads all Tenant A sales (3 rows) and 0 from Tenant B',
  $q$SELECT count(*)::int FROM public.sales_logs
     WHERE id IN (
       'c0000000-0000-0000-0000-000000000001',
       'c0000000-0000-0000-0000-000000000002',
       'c0000000-0000-0000-0000-000000000003',
       'c0000000-0000-0000-0000-000000000004'
     )$q$,
  3
);
SELECT pg_temp.expect_ok(
  'A5 super_admin approves non-report and manager sales inside Tenant A',
  $q$UPDATE public.sales_logs
        SET status = 'approved'
      WHERE id IN (
        'c0000000-0000-0000-0000-000000000002',
        'c0000000-0000-0000-0000-000000000003'
      )$q$
);
SELECT pg_temp.expect_denied(
  'A5 super_admin cannot touch Tenant B sale',
  $q$UPDATE public.sales_logs
        SET client_name = 'Cross Tenant Tamper'
      WHERE id = 'c0000000-0000-0000-0000-000000000004'$q$
);

-- ==============================================================================
-- Final Report & Rollback
-- ==============================================================================
RESET ROLE;

DO $$
DECLARE
  v_failures text;
BEGIN
  SELECT string_agg(check_name || ': ' || detail, E'\n' ORDER BY check_name)
    INTO v_failures
  FROM pra_assert_failures;

  IF v_failures IS NOT NULL THEN
    RAISE EXCEPTION E'PR A security proof checks failed:\n%', v_failures;
  END IF;

  RAISE NOTICE 'All PR A security proof checks passed.';
END $$;

ROLLBACK;
