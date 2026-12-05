-- Proof script for 20261205_drop_anon_capture_and_lock_privileged_columns.sql
--
-- Run against a LOCAL or STAGING database after the migration is applied.
-- Do NOT run this against production (uzlzukfrvnwkbvwdcusz).
--
-- The script inserts throwaway auth/users/tenant rows, checks the escalation
-- matrix, then ROLLBACK so nothing is kept. It expects Supabase auth.uid()
-- (request.jwt.claim.sub / request.jwt.claims) and the auth.users table.
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/lock_privileged_columns.sql
--
-- A failing assertion raises and aborts the transaction (no rows committed).

BEGIN;

CREATE TEMP TABLE privilege_assert_failures (
  check_name text PRIMARY KEY,
  detail text
);

-- Fixed ids so the script can be read without guessing.
-- These are not production users.
DO $$
DECLARE
  v_tenant_a uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_tenant_b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_employee uuid := '11111111-1111-1111-1111-111111111111';
  v_manager uuid := '22222222-2222-2222-2222-222222222222';
  v_admin uuid := '33333333-3333-3333-3333-333333333333';
  v_platform uuid := '44444444-4444-4444-4444-444444444444';
BEGIN
  INSERT INTO public.tenants (id, name, subscription_status, subscription_plan, max_employees)
  VALUES
    (v_tenant_a, 'Privilege Test A', 'active', 'annual', 50),
    (v_tenant_b, 'Privilege Test B', 'active', 'monthly', 10);

  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  VALUES
    ('00000000-0000-0000-0000-000000000000', v_employee, 'authenticated', 'authenticated',
     'priv-employee@example.test', extensions.crypt('test-pass', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_manager, 'authenticated', 'authenticated',
     'priv-manager@example.test', extensions.crypt('test-pass', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_admin, 'authenticated', 'authenticated',
     'priv-admin@example.test', extensions.crypt('test-pass', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    ('00000000-0000-0000-0000-000000000000', v_platform, 'authenticated', 'authenticated',
     'priv-platform@example.test', extensions.crypt('test-pass', extensions.gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());

  -- handle_new_user inserts a default employee row. Shape it as postgres
  -- (trigger bypass) so the fixtures match the roles under test.
  UPDATE public.users
  SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Test Employee',
      basic_salary = 5000, iban = 'EG000', national_id = '29901010000000',
      is_platform_admin = false, mobile = '01000000001'
  WHERE id = v_employee;

  UPDATE public.users
  SET tenant_id = v_tenant_a, role = 'manager', full_name = 'Test Manager',
      basic_salary = 8000, is_platform_admin = false
  WHERE id = v_manager;

  UPDATE public.users
  SET tenant_id = v_tenant_a, role = 'super_admin', full_name = 'Test Admin',
      basic_salary = 12000, is_platform_admin = false
  WHERE id = v_admin;

  UPDATE public.users
  SET tenant_id = v_tenant_a, role = 'super_admin', full_name = 'Test Platform',
      basic_salary = 15000, is_platform_admin = true
  WHERE id = v_platform;
END $$;

-- SET LOCAL inside a function is reverted when the function returns, so the
-- JWT and role are switched at the top level. The helpers only run the UPDATE.
GRANT ALL ON TABLE privilege_assert_failures TO authenticated;

CREATE OR REPLACE FUNCTION pg_temp.expect_denied(p_name text, p_sql text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_count int := 0;
BEGIN
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      INSERT INTO privilege_assert_failures VALUES (p_name, 'update changed ' || v_count || ' row(s)');
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE = '42501' OR SQLERRM LIKE 'Security violation:%' THEN
        NULL;
      ELSE
        INSERT INTO privilege_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
      END IF;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.expect_ok(p_name text, p_sql text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_count int := 0;
BEGIN
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      INSERT INTO privilege_assert_failures VALUES (p_name, 'update matched 0 rows');
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      INSERT INTO privilege_assert_failures VALUES (p_name, SQLSTATE || ' ' || SQLERRM);
  END;
END;
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect_denied(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION pg_temp.expect_ok(text, text) TO authenticated;

-- Employee JWT. set_config(..., true) is transaction-local and survives later statements.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '11111111-1111-1111-1111-111111111111', 'role', 'authenticated')::text,
  true
);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  IF auth.uid() IS DISTINCT FROM '11111111-1111-1111-1111-111111111111'::uuid THEN
    RAISE EXCEPTION 'auth.uid() was not applied (got %)', auth.uid();
  END IF;
END $$;

SELECT pg_temp.expect_denied(
  'employee cannot set is_platform_admin',
  'UPDATE public.users SET is_platform_admin = true WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'employee cannot raise basic_salary',
  'UPDATE public.users SET basic_salary = 999999 WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'employee cannot change role',
  'UPDATE public.users SET role = ''super_admin'' WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'employee cannot change tenant_id',
  'UPDATE public.users SET tenant_id = ''bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'' WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'employee cannot change iban',
  'UPDATE public.users SET iban = ''EG999'' WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'employee cannot change national_id',
  'UPDATE public.users SET national_id = ''30000000000000'' WHERE id = auth.uid()'
);
SELECT pg_temp.expect_ok(
  'employee can update own mobile',
  'UPDATE public.users SET mobile = ''01099998888'' WHERE id = auth.uid()'
);

-- Confirm the allowed write landed and the blocked ones did not.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = '11111111-1111-1111-1111-111111111111'
      AND mobile = '01099998888'
      AND basic_salary = 5000
      AND COALESCE(is_platform_admin, false) = false
      AND role::text = 'employee'
      AND iban = 'EG000'
  ) THEN
    INSERT INTO privilege_assert_failures
    VALUES ('employee row stayed locked aside from mobile', 'unexpected column values');
  END IF;
END $$;

-- Manager cannot edit a teammate's salary (RLS or the trigger).
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '22222222-2222-2222-2222-222222222222', 'role', 'authenticated')::text,
  true
);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied(
  'manager cannot change employee salary',
  'UPDATE public.users SET basic_salary = 1 WHERE id = ''11111111-1111-1111-1111-111111111111'''
);

-- Tenant super_admin: HR edits in-tenant pass; privilege columns fail.
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '33333333-3333-3333-3333-333333333333', 'role', 'authenticated')::text,
  true
);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_ok(
  'tenant admin can set employee salary and iban',
  'UPDATE public.users SET basic_salary = 6400, iban = ''EG6400'', job_title = ''Cashier'' WHERE id = ''11111111-1111-1111-1111-111111111111'''
);
SELECT pg_temp.expect_ok(
  'tenant admin can change employee role inside the tenant',
  'UPDATE public.users SET role = ''manager'' WHERE id = ''11111111-1111-1111-1111-111111111111'''
);
SELECT pg_temp.expect_denied(
  'tenant admin cannot grant is_platform_admin',
  'UPDATE public.users SET is_platform_admin = true WHERE id = auth.uid()'
);
SELECT pg_temp.expect_denied(
  'tenant admin cannot move an employee to another tenant',
  'UPDATE public.users SET tenant_id = ''bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'' WHERE id = ''11111111-1111-1111-1111-111111111111'''
);
SELECT pg_temp.expect_ok(
  'tenant admin can update own company name and logo',
  'UPDATE public.tenants SET name = ''Privilege Test A renamed'', logo_url = ''https://example.test/logo.png'' WHERE id = ''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
);
SELECT pg_temp.expect_denied(
  'tenant admin cannot change max_employees',
  'UPDATE public.tenants SET max_employees = 9999 WHERE id = ''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
);
SELECT pg_temp.expect_denied(
  'tenant admin cannot change subscription_status',
  'UPDATE public.tenants SET subscription_status = ''active'', subscription_expires_at = now() + interval ''10 years'' WHERE id = ''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
);
SELECT pg_temp.expect_denied(
  'tenant admin cannot change subscription_plan',
  'UPDATE public.tenants SET subscription_plan = ''enterprise'' WHERE id = ''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
);

-- Platform admin can extend the subscription.
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '44444444-4444-4444-4444-444444444444', 'role', 'authenticated')::text,
  true
);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_ok(
  'platform admin can update subscription and seats',
  'UPDATE public.tenants SET subscription_status = ''active'', subscription_plan = ''enterprise'', max_employees = 80, subscription_expires_at = now() + interval ''1 year'' WHERE id = ''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
);

RESET ROLE;

DO $$
DECLARE
  v_failures text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.tenants
    WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      AND name = 'Privilege Test A renamed'
      AND max_employees = 80
      AND subscription_plan = 'enterprise'
  ) IS NOT TRUE THEN
    INSERT INTO privilege_assert_failures
    VALUES ('platform subscription write visible', 'tenant row did not match');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE id = '11111111-1111-1111-1111-111111111111'
      AND basic_salary = 6400
      AND iban = 'EG6400'
      AND tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      AND COALESCE(is_platform_admin, false) = false
  ) IS NOT TRUE THEN
    INSERT INTO privilege_assert_failures
    VALUES ('tenant admin HR write visible', 'employee row did not match');
  END IF;

  SELECT string_agg(check_name || ': ' || detail, E'\n' ORDER BY check_name)
    INTO v_failures
  FROM privilege_assert_failures;

  IF v_failures IS NOT NULL THEN
    RAISE EXCEPTION E'Privilege checks failed:\n%', v_failures;
  END IF;

  RAISE NOTICE 'All privilege checks passed.';
END $$;

ROLLBACK;
