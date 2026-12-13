-- ==============================================================================
-- Proof script for 20261214120000_advances_review_manager.sql (PR B2)
--
-- Run ONLY against a LOCAL or STAGING database after applying the migration.
-- NEVER run against production (uzlzukfrvnwkbvwdcusz).
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/advances_review_manager.sql
--
-- Matrix covered inside BEGIN ... ROLLBACK:
--   1. employee calling review_advance                       => REJECTED
--   2. manager of someone else (non-report)                  => REJECTED
--   3. manager reviewing their OWN advance                   => REJECTED
--   4. cross-tenant admin / manager                          => REJECTED
--   5. manager when no tenant_settings row exists (defaults) => ENFORCED (50% cap blocks over-cap)
--   6. manager on direct report with basic_salary = 0        => REJECTED
--   7. manager before advance_eligibility_day                => REJECTED
--   8. manager of direct report approving valid row          => OK (override = false)
--   9. double review of already-reviewed advance             => REJECTED
--  10. manager over-budget approval                          => REJECTED
--  11. super_admin overriding over-budget + zero-salary      => OK (audit override = true)
-- ==============================================================================

BEGIN;

CREATE TEMP TABLE prb_assert_failures (
  check_name text PRIMARY KEY,
  detail text
);

GRANT ALL ON TABLE prb_assert_failures TO authenticated, anon, service_role;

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

CREATE OR REPLACE FUNCTION pg_temp.expect_rpc_denied(p_name text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
    INSERT INTO prb_assert_failures VALUES (p_name, 'expected exception, but RPC succeeded');
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE IN ('42501', '22023') THEN
        NULL;
      ELSE
        INSERT INTO prb_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
      END IF;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.expect_rpc_ok(p_name text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION
    WHEN OTHERS THEN
      INSERT INTO prb_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
  END;
END;
$$;

GRANT EXECUTE ON FUNCTION pg_temp.switch_jwt(uuid, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.expect_rpc_denied(text, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.expect_rpc_ok(text, text) TO authenticated, anon, service_role;

-- ------------------------------------------------------------------------------
-- Throwaway Fixtures
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_a  uuid := 'aaaa00b2-0000-0000-0000-000000000001';
  v_tenant_b  uuid := 'bbbb00b2-0000-0000-0000-000000000002';
  v_emp_1     uuid := '100000b2-0000-0000-0000-000000000001'; -- direct report of v_mgr_1 (salary 10,000 => 50% cap = 5,000)
  v_emp_2     uuid := '100000b2-0000-0000-0000-000000000002'; -- non-report (salary 10,000)
  v_emp_zero  uuid := '100000b2-0000-0000-0000-000000000003'; -- direct report of v_mgr_1 with basic_salary = 0
  v_mgr_1     uuid := '200000b2-0000-0000-0000-000000000001'; -- manager of v_emp_1 & v_emp_zero (salary 16,000)
  v_admin_a   uuid := '300000b2-0000-0000-0000-000000000001'; -- super_admin of Tenant A
  v_admin_b   uuid := '300000b2-0000-0000-0000-000000000002'; -- super_admin of Tenant B
  v_month     date := date_trunc('month', (now() AT TIME ZONE 'Africa/Cairo')::date)::date;
BEGIN
  INSERT INTO public.tenants (id, name, subscription_status, subscription_plan, max_employees)
  VALUES
    (v_tenant_a, 'PR-B Test Tenant A', 'active', 'annual', 50),
    (v_tenant_b, 'PR-B Test Tenant B', 'active', 'monthly', 20);

  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  VALUES
    ('00000000-0000-0000-0000-000000000000', v_emp_1, 'authenticated', 'authenticated',
     'prb-emp1@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_emp_2, 'authenticated', 'authenticated',
     'prb-emp2@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_emp_zero, 'authenticated', 'authenticated',
     'prb-empzero@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_mgr_1, 'authenticated', 'authenticated',
     'prb-mgr1@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_admin_a, 'authenticated', 'authenticated',
     'prb-admina@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_admin_b, 'authenticated', 'authenticated',
     'prb-adminb@example.test', extensions.crypt('test-pass-123', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'manager', full_name = 'Manager One', basic_salary = 16000, is_platform_admin = false
   WHERE id = v_mgr_1;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Employee One', manager_id = v_mgr_1, basic_salary = 10000, is_platform_admin = false
   WHERE id = v_emp_1;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Employee Two', manager_id = NULL, basic_salary = 10000, is_platform_admin = false
   WHERE id = v_emp_2;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Employee Zero Salary', manager_id = v_mgr_1, basic_salary = 0, is_platform_admin = false
   WHERE id = v_emp_zero;

  UPDATE public.users
     SET tenant_id = v_tenant_a, role = 'super_admin', full_name = 'Admin A', basic_salary = 20000, is_platform_admin = false
   WHERE id = v_admin_a;

  UPDATE public.users
     SET tenant_id = v_tenant_b, role = 'super_admin', full_name = 'Admin B', basic_salary = 20000, is_platform_admin = false
   WHERE id = v_admin_b;

  INSERT INTO public.advances (id, tenant_id, user_id, amount, month, status, notes)
  VALUES
    -- Adv 1: Direct report Emp 1 valid 2,500 EGP
    ('b2000000-0000-0000-0000-000000000001', v_tenant_a, v_emp_1, 2500, v_month, 'pending', 'Medical expense'),
    -- Adv 2: Non-report Emp 2 valid 2,000 EGP
    ('b2000000-0000-0000-0000-000000000002', v_tenant_a, v_emp_2, 2000, v_month, 'pending', 'Family expense'),
    -- Adv 3: Manager 1's own advance 3,000 EGP
    ('b2000000-0000-0000-0000-000000000003', v_tenant_a, v_mgr_1, 3000, v_month, 'pending', 'Manager own request'),
    -- Adv 4: Over-budget advance for Emp 1 (2,000 EGP -> after Adv 1 (2,500) + Adv 2 (2,000) = 4,500, another 2,000 = 6,500 > 6,000 company budget)
    ('b2000000-0000-0000-0000-000000000004', v_tenant_a, v_emp_1, 2000, v_month, 'pending', 'Second advance pushing over tenant budget'),
    -- Adv 5: Over 50% salary cap (6,000 > 5,000) used to test missing tenant_settings row defaults
    ('b2000000-0000-0000-0000-000000000005', v_tenant_a, v_emp_1, 6000, (v_month - interval '1 month')::date, 'pending', 'Over 50% cap without tenant_settings row'),
    -- Adv 6: Employee with basic_salary = 0 (500 EGP)
    ('b2000000-0000-0000-0000-000000000006', v_tenant_a, v_emp_zero, 500, v_month, 'pending', 'Zero basic salary advance');
END $$;

-- 0. Missing `tenant_settings` row test: Tenant A currently has NO `tenant_settings` row yet!
--    Default 50% cap must still block Manager 1 from approving Adv 5 (6,000 > 50% of 10,000).
RESET ROLE;
SELECT pg_temp.switch_jwt('200000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rpc_denied(
  'B2 manager blocked by default 50% cap even when tenant_settings row is missing',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000005', 'approved', NULL)$q$
);

-- Now insert tenant_settings for Tenant A & Tenant B
RESET ROLE;
INSERT INTO public.tenant_settings (
  tenant_id,
  enable_advances,
  max_advance_percentage,
  advance_eligibility_day,
  max_monthly_tenant_advance_budget
)
VALUES
  ('aaaa00b2-0000-0000-0000-000000000001', true, 50, 1, 6000),
  ('bbbb00b2-0000-0000-0000-000000000002', true, 50, 1, 10000);

-- 1. anon cannot execute review_advance
SELECT pg_temp.switch_jwt(NULL, 'anon');
SET LOCAL ROLE anon;
SELECT pg_temp.expect_rpc_denied(
  'B2 anon cannot execute review_advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'approved', NULL)$q$
);

-- 2. Employee cannot review any advance
RESET ROLE;
SELECT pg_temp.switch_jwt('100000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rpc_denied(
  'B2 employee cannot approve advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'approved', NULL)$q$
);

-- 3. Cross-tenant super_admin (Tenant B) cannot review Tenant A advance
RESET ROLE;
SELECT pg_temp.switch_jwt('300000b2-0000-0000-0000-000000000002');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rpc_denied(
  'B2 cross-tenant super_admin rejected',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'approved', NULL)$q$
);

-- 4. Manager of Emp 1 & Emp Zero:
--    - cannot review non-report Emp 2 (Adv 2)
--    - cannot review own advance (Adv 3)
--    - cannot approve direct report with basic_salary = 0 (Adv 6)
RESET ROLE;
SELECT pg_temp.switch_jwt('200000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_rpc_denied(
  'B2 manager cannot review non-report advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000002', 'approved', NULL)$q$
);

SELECT pg_temp.expect_rpc_denied(
  'B2 manager cannot review own advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000003', 'approved', NULL)$q$
);

SELECT pg_temp.expect_rpc_denied(
  'B2 manager cannot approve advance when employee basic_salary = 0',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000006', 'approved', NULL)$q$
);

-- 5. Eligibility day gate: set eligibility day = 32 temporarily -> manager rejected; restore to 1 -> manager approval succeeds
RESET ROLE;
UPDATE public.tenant_settings
   SET advance_eligibility_day = 32
 WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001';

SELECT pg_temp.switch_jwt('200000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rpc_denied(
  'B2 manager approval before advance_eligibility_day rejected',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'approved', NULL)$q$
);

RESET ROLE;
UPDATE public.tenant_settings
   SET advance_eligibility_day = 1
 WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001';

SELECT pg_temp.switch_jwt('200000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rpc_ok(
  'B2 manager of direct report approves valid advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'approved', NULL)$q$
);

-- 6. Double review of already-approved advance -> REJECTED
SELECT pg_temp.expect_rpc_denied(
  'B2 double review of already-approved advance rejected',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000001', 'rejected', 'Too late')$q$
);

-- 7. Tenant A super_admin approves non-report Adv 2 (brings tenant approved total to 2,500 + 2,000 = 4,500 / 6,000)
--    and rejects Manager 1's own advance Adv 3 with reason
RESET ROLE;
SELECT pg_temp.switch_jwt('300000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_rpc_ok(
  'B2 super_admin approves non-report advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000002', 'approved', NULL)$q$
);

SELECT pg_temp.expect_rpc_ok(
  'B2 super_admin rejects manager advance with reason',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000003', 'rejected', 'Defer to next cycle')$q$
);

-- 8. Over-budget check: Adv 4 (2,000 EGP) + 4,500 EGP already approved = 6,500 EGP > 6,000 EGP budget
--    - Manager 1 -> REJECTED
--    - Super Admin A -> ALLOWED (override recorded in system_audit_logs!)
RESET ROLE;
SELECT pg_temp.switch_jwt('200000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_rpc_denied(
  'B2 manager over-budget advance approval rejected',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000004', 'approved', NULL)$q$
);

RESET ROLE;
UPDATE public.tenant_settings
   SET advance_eligibility_day = 32
 WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001';

SELECT pg_temp.switch_jwt('300000b2-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect_rpc_ok(
  'B2 super_admin overrides over-budget + pre-eligibility-day advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000004', 'approved', NULL)$q$
);

SELECT pg_temp.expect_rpc_ok(
  'B2 super_admin overrides basic_salary = 0 advance',
  $q$SELECT public.review_advance('b2000000-0000-0000-0000-000000000006', 'approved', NULL)$q$
);

-- 9. Verify reviewer columns, non-override vs override audit flags, and notifications
RESET ROLE;
DO $$
DECLARE
  v_failures text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.advances
    WHERE id = 'b2000000-0000-0000-0000-000000000001'
      AND status = 'approved'
      AND reviewed_by = '200000b2-0000-0000-0000-000000000001'
      AND reviewed_at IS NOT NULL
  ) THEN
    INSERT INTO prb_assert_failures VALUES ('B2 reviewer metadata set on approval', 'advances row metadata missing');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.system_audit_logs
    WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001'
      AND action_type = 'APPROVE_ADVANCE'
      AND entity_id = 'b2000000-0000-0000-0000-000000000001'
      AND (details->>'override')::boolean = false
  ) THEN
    INSERT INTO prb_assert_failures VALUES ('B2 normal approval recorded with override=false', 'missing or wrong override flag');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.system_audit_logs
    WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001'
      AND action_type = 'APPROVE_ADVANCE'
      AND entity_id = 'b2000000-0000-0000-0000-000000000004'
      AND (details->>'override')::boolean = true
      AND (details->'override_reasons') ? 'exceeds_company_monthly_budget'
      AND (details->'override_reasons') ? 'before_eligibility_day'
  ) THEN
    INSERT INTO prb_assert_failures VALUES ('B2 super_admin budget/eligibility override flagged in audit log', 'missing override=true or reasons');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.system_audit_logs
    WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001'
      AND action_type = 'APPROVE_ADVANCE'
      AND entity_id = 'b2000000-0000-0000-0000-000000000006'
      AND (details->>'override')::boolean = true
      AND (details->'override_reasons') ? 'zero_basic_salary'
  ) THEN
    INSERT INTO prb_assert_failures VALUES ('B2 super_admin zero-salary override flagged in audit log', 'missing zero_basic_salary override');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.notifications
    WHERE tenant_id = 'aaaa00b2-0000-0000-0000-000000000001'
      AND user_id = '100000b2-0000-0000-0000-000000000001'
  ) THEN
    INSERT INTO prb_assert_failures VALUES ('B2 notification written for employee', 'missing notifications row');
  END IF;

  SELECT string_agg(check_name || ': ' || detail, E'\n' ORDER BY check_name)
    INTO v_failures
  FROM prb_assert_failures;

  IF v_failures IS NOT NULL THEN
    RAISE EXCEPTION E'PR B2 review_advance proof checks failed:\n%', v_failures;
  END IF;

  RAISE NOTICE 'All PR B2 review_advance proof checks passed.';
END $$;

ROLLBACK;
