-- ==============================================================================
-- Proof test for 20261216130000_users_self_insert_guard.sql
--
-- Run against a LOCAL or STAGING database after applying the migration.
-- NEVER run against production (uzlzukfrvnwkbvwdcusz).
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/users_self_insert_guard.sql
--
-- Runs inside BEGIN ... ROLLBACK so zero rows are persisted.
-- ==============================================================================

BEGIN;

CREATE TEMP TABLE users_guard_failures (
    check_name TEXT PRIMARY KEY,
    detail     TEXT
);

GRANT ALL ON TABLE users_guard_failures TO authenticated, anon;

DO $$
DECLARE
    v_tenant_a      UUID := 'a1000000-0000-0000-0000-000000000001';
    v_tenant_b      UUID := 'b1000000-0000-0000-0000-000000000002';
    v_admin_a       UUID := '11000000-0000-0000-0000-000000000001';
    v_emp_a         UUID := '11000000-0000-0000-0000-000000000002';
    v_emp_b         UUID := '11000000-0000-0000-0000-000000000003';
    v_orphan_auth   UUID := '11000000-0000-0000-0000-000000000004';
    v_onboard_auth  UUID := '11000000-0000-0000-0000-000000000005';
    v_svc_auth      UUID := '11000000-0000-0000-0000-000000000006';
    v_has_row       BOOLEAN := false;
BEGIN
    INSERT INTO public.tenants (id, name, subscription_status, subscription_plan, max_employees, subscription_expires_at)
    VALUES
        (v_tenant_a, 'Guard Tenant A', 'active', 'annual', 20, now() + INTERVAL '90 days'),
        (v_tenant_b, 'Guard Tenant B', 'active', 'annual', 20, now() + INTERVAL '90 days');

    -- 1. Verify handle_new_user signup trigger STILL creates public.users row
    INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    VALUES
        ('00000000-0000-0000-0000-000000000000', v_admin_a, 'authenticated', 'authenticated',
         'guard-admin-a@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Admin A"}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_emp_a, 'authenticated', 'authenticated',
         'guard-emp-a@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Emp A"}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_emp_b, 'authenticated', 'authenticated',
         'guard-emp-b@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Emp B"}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_orphan_auth, 'authenticated', 'authenticated',
         'guard-orphan@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Orphan Attacker"}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_onboard_auth, 'authenticated', 'authenticated',
         'guard-onboard@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"New Founder"}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_svc_auth, 'authenticated', 'authenticated',
         'guard-svc@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Svc User"}'::jsonb, now(), now());

    SELECT EXISTS (SELECT 1 FROM public.users WHERE id = v_onboard_auth) INTO v_has_row;
    IF NOT v_has_row THEN
        INSERT INTO users_guard_failures VALUES ('signup_trigger_creates_row', 'handle_new_user did not create public.users row');
    END IF;

    -- Shape fixture users as postgres
    UPDATE public.users SET tenant_id = v_tenant_a, role = 'super_admin', full_name = 'Admin A' WHERE id = v_admin_a;
    UPDATE public.users SET tenant_id = v_tenant_a, role = 'employee', full_name = 'Emp A' WHERE id = v_emp_a;
    UPDATE public.users SET tenant_id = v_tenant_b, role = 'employee', full_name = 'Emp B' WHERE id = v_emp_b;

    -- Remove orphan attacker's and service user's public.users rows as postgres to simulate the no-row state
    DELETE FROM public.users WHERE id IN (v_orphan_auth, v_svc_auth);

    -- Seed a valid activation token for onboarding claim test
    INSERT INTO public.tenant_invitations (token, company_name, email, role, plan_type, is_used, expires_at)
    VALUES ('guard-test-activation-token-001', 'Guard Onboard Co', 'guard-onboard@example.test', 'super_admin', 'annual', false, now() + INTERVAL '7 days');
END $$;

-- ------------------------------------------------------------------------------
-- 2. Orphan authenticated user CANNOT self-insert as super_admin into Tenant B
--    and CANNOT self-insert even as employee
-- ------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000004', true);

DO $$
BEGIN
    BEGIN
        INSERT INTO public.users (id, tenant_id, role, full_name, email)
        VALUES (
            '11000000-0000-0000-0000-000000000004'::uuid,
            'b1000000-0000-0000-0000-000000000002'::uuid,
            'super_admin',
            'Attacker',
            'guard-orphan@example.test'
        );
        INSERT INTO users_guard_failures VALUES ('self_insert_super_admin_blocked', 'Self-insert as super_admin into Tenant B succeeded');
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    WHEN OTHERS THEN
        IF SQLSTATE <> '42501' THEN
            INSERT INTO users_guard_failures VALUES ('self_insert_super_admin_blocked', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;

    BEGIN
        INSERT INTO public.users (id, tenant_id, role, full_name, email)
        VALUES (
            '11000000-0000-0000-0000-000000000004'::uuid,
            NULL,
            'employee',
            'Attacker',
            'guard-orphan@example.test'
        );
        INSERT INTO users_guard_failures VALUES ('self_insert_employee_blocked', 'Self-insert as employee succeeded despite revoked INSERT');
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    WHEN OTHERS THEN
        IF SQLSTATE <> '42501' THEN
            INSERT INTO users_guard_failures VALUES ('self_insert_employee_blocked', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;
END $$;

-- ------------------------------------------------------------------------------
-- 3. Tenant super_admin: self-DELETE blocked, cross-tenant DELETE blocked,
--    same-tenant coworker DELETE allowed, admin_provision_employee still works
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000001', true);

DO $$
DECLARE
    v_deleted INT := 0;
    v_res     JSONB;
BEGIN
    -- Self-delete MUST delete 0 rows
    DELETE FROM public.users WHERE id = '11000000-0000-0000-0000-000000000001'::uuid;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted > 0 THEN
        INSERT INTO users_guard_failures VALUES ('self_delete_blocked', 'Tenant super_admin deleted own row');
    END IF;

    -- Cross-tenant delete MUST delete 0 rows
    DELETE FROM public.users WHERE id = '11000000-0000-0000-0000-000000000003'::uuid;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted > 0 THEN
        INSERT INTO users_guard_failures VALUES ('cross_tenant_delete_blocked', 'Tenant super_admin deleted user from another tenant');
    END IF;

    -- Deleting a non-platform coworker in own tenant MUST still work
    DELETE FROM public.users WHERE id = '11000000-0000-0000-0000-000000000002'::uuid;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted <> 1 THEN
        INSERT INTO users_guard_failures VALUES ('admin_delete_coworker_allowed', 'Expected 1 coworker deleted, got ' || v_deleted);
    END IF;

    -- admin_provision_employee MUST still work cleanly
    BEGIN
        v_res := public.admin_provision_employee(
            'guard-provisioned@example.test',
            'StrongPass123!',
            'Provisioned Emp',
            'employee',
            NULL,
            '{}'::jsonb
        );
        IF COALESCE((v_res->>'success')::boolean, false) IS DISTINCT FROM true THEN
            INSERT INTO users_guard_failures VALUES ('admin_provision_works', 'Unexpected result: ' || COALESCE(v_res::text, 'NULL'));
        END IF;
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO users_guard_failures VALUES ('admin_provision_works', SQLSTATE || ' ' || SQLERRM);
    END;
END $$;

-- ------------------------------------------------------------------------------
-- 4. Onboarding claim_activation_token STILL works cleanly for authenticated user
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000005', true);

DO $$
DECLARE
    v_claim JSONB;
BEGIN
    v_claim := public.claim_activation_token(
        'guard-test-activation-token-001',
        '11000000-0000-0000-0000-000000000005'::uuid,
        'Guard Onboard Co'
    );
    IF COALESCE((v_claim->>'success')::boolean, false) IS DISTINCT FROM true THEN
        INSERT INTO users_guard_failures VALUES ('onboarding_claim_works', 'claim_activation_token failed: ' || COALESCE(v_claim::text, 'NULL'));
    END IF;
EXCEPTION WHEN OTHERS THEN
    INSERT INTO users_guard_failures VALUES ('onboarding_claim_works', SQLSTATE || ' ' || SQLERRM);
END $$;

-- ------------------------------------------------------------------------------
-- 5. anon cannot INSERT into public.users
-- ------------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;

DO $$
BEGIN
    INSERT INTO public.users (id, tenant_id, role, full_name, email)
    VALUES (
        '11000000-0000-0000-0000-000000000004'::uuid,
        'b1000000-0000-0000-0000-000000000002'::uuid,
        'super_admin',
        'Anon Attacker',
        'anon@example.test'
    );
    INSERT INTO users_guard_failures VALUES ('anon_insert_blocked', 'anon inserted into public.users');
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
WHEN OTHERS THEN
    IF SQLSTATE <> '42501' THEN
        INSERT INTO users_guard_failures VALUES ('anon_insert_blocked', SQLSTATE || ' ' || SQLERRM);
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 6. service_role remains unaffected (can INSERT & DELETE directly)
-- ------------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE service_role;

DO $$
BEGIN
    INSERT INTO public.users (id, tenant_id, role, full_name, email)
    VALUES (
        '11000000-0000-0000-0000-000000000006'::uuid,
        'a1000000-0000-0000-0000-000000000001'::uuid,
        'employee',
        'Svc User',
        'guard-svc@example.test'
    );
    DELETE FROM public.users WHERE id = '11000000-0000-0000-0000-000000000006'::uuid;
EXCEPTION WHEN OTHERS THEN
    INSERT INTO users_guard_failures VALUES ('service_role_unaffected', SQLSTATE || ' ' || SQLERRM);
END $$;

-- ------------------------------------------------------------------------------
-- Final assertion gate
-- ------------------------------------------------------------------------------
RESET ROLE;

DO $$
DECLARE
    v_count   INTEGER;
    v_summary TEXT;
BEGIN
    SELECT count(*), string_agg(check_name || ': ' || detail, E'\n')
      INTO v_count, v_summary
    FROM users_guard_failures;

    IF v_count > 0 THEN
        RAISE EXCEPTION E'users_self_insert_guard proof test failed (% failure(s)):\n%', v_count, v_summary;
    END IF;
END $$;

ROLLBACK;
