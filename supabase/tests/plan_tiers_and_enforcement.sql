-- ==============================================================================
-- Proof test for 20261215120000_plan_tiers_and_enforcement.sql
--
-- Run against a LOCAL or STAGING database after applying the migration.
-- NEVER run against production (uzlzukfrvnwkbvwdcusz).
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/plan_tiers_and_enforcement.sql
--
-- Runs inside BEGIN ... ROLLBACK so zero rows are persisted.
-- ==============================================================================

BEGIN;

CREATE TEMP TABLE plan_assert_failures (
    check_name TEXT PRIMARY KEY,
    detail     TEXT
);

GRANT ALL ON TABLE plan_assert_failures TO authenticated;

DO $$
DECLARE
    v_tenant_cap     UUID := 'c1111111-1111-1111-1111-111111111111';
    v_tenant_grace   UUID := 'c2222222-2222-2222-2222-222222222222';
    v_tenant_expired UUID := 'c3333333-3333-3333-3333-333333333333';
    v_tenant_susp    UUID := 'c4444444-4444-4444-4444-444444444444';
    v_tenant_unlim   UUID := 'c5555555-5555-5555-5555-555555555555';
    v_admin_cap      UUID := 'd1111111-1111-1111-1111-111111111111';
    v_emp_cap        UUID := 'd1111111-1111-1111-1111-111111111112';
    v_emp_extra      UUID := 'd1111111-1111-1111-1111-111111111113';
    v_admin_grace    UUID := 'd2222222-2222-2222-2222-222222222221';
    v_admin_expired  UUID := 'd3333333-3333-3333-3333-333333333331';
    v_admin_susp     UUID := 'd4444444-4444-4444-4444-444444444441';
    v_platform_admin UUID := 'd5555555-5555-5555-5555-555555555551';
    v_main_order_id   UUID := 'e1111111-1111-1111-1111-111111111111';
    v_addon_cap_id    UUID := 'e2222222-2222-2222-2222-222222222222';
    v_addon_unlim_id  UUID := 'e3333333-3333-3333-3333-333333333333';
    v_addon_exp_id    UUID := 'e4444444-4444-4444-4444-444444444444';
BEGIN
    -- 1. Create test tenants:
    --    a) starter tenant at cap=2 (healthy)
    --    b) growth tenant in 7-day grace (expired 3 days ago)
    --    c) scale tenant expired past 7-day grace (expired 10 days ago)
    --    d) legacy tenant (plan_tier NULL) suspended
    --    e) unlimited tenant (max_employees NULL)
    INSERT INTO public.tenants (id, name, subscription_status, subscription_plan, plan_tier, max_employees, subscription_expires_at)
    VALUES
        (v_tenant_cap,     'Cap Test Co',       'active',    'annual',  'starter',  2,    now() + INTERVAL '60 days'),
        (v_tenant_grace,   'Grace Test Co',     'active',    'monthly', 'growth',   50,   now() - INTERVAL '3 days'),
        (v_tenant_expired, 'Expired Test Co',   'active',    'annual',  'scale',    100,  now() - INTERVAL '10 days'),
        (v_tenant_susp,    'Legacy Susp Co',    'suspended', 'annual',  NULL,       10,   now() + INTERVAL '90 days'),
        (v_tenant_unlim,   'Unlimited Test Co', 'active',    'annual',  'business', NULL, now() + INTERVAL '90 days');

    -- Verify additive subscription_orders columns (main order + linked seat_addon, all with unique order_number)
    INSERT INTO public.subscription_orders (
        id, order_number, tenant_id, company_name, plan_type, billing_cycle, plan_tier,
        order_kind, extra_seats, extra_seat_unit_price, amount, payment_status, starts_at, expires_at
    )
    VALUES (
        v_main_order_id, 'TEST-MAIN-001', v_tenant_cap, 'Cap Test Co', 'annual', 'annual', 'starter',
        'subscription', 5, 450, 8250, 'paid', CURRENT_DATE, CURRENT_DATE + 365
    );

    INSERT INTO public.subscription_orders (
        id, order_number, tenant_id, company_name, plan_type, billing_cycle, plan_tier,
        order_kind, parent_order_id, extra_seats, extra_seat_unit_price, amount, payment_status, starts_at, expires_at
    )
    VALUES
        (
            v_addon_cap_id, 'TEST-ADDON-001', v_tenant_cap, 'Cap Test Co', 'annual', 'annual', 'starter',
            'seat_addon', v_main_order_id, 3, 400, 1200, 'pending', CURRENT_DATE, CURRENT_DATE + 365
        ),
        (
            v_addon_unlim_id, 'TEST-ADDON-UNLIM-001', v_tenant_unlim, 'Unlimited Test Co', 'annual', 'annual', 'business',
            'seat_addon', NULL, 10, 350, 3500, 'pending', CURRENT_DATE, CURRENT_DATE + 365
        ),
        (
            v_addon_exp_id, 'TEST-ADDON-EXP-001', v_tenant_cap, 'Cap Test Co', 'annual', 'annual', 'starter',
            'seat_addon', v_main_order_id, 4, 400, 1600, 'pending', CURRENT_DATE - 30, CURRENT_DATE - 2
        );

    -- Verify invalid order_kind is rejected by CHECK constraint
    BEGIN
        INSERT INTO public.subscription_orders (
            order_number, tenant_id, company_name, plan_type, order_kind, amount, payment_status
        ) VALUES (
            'TEST-BOGUS-001', v_tenant_cap, 'Cap Test Co', 'annual', 'bogus_kind', 100, 'pending'
        );
        INSERT INTO plan_assert_failures VALUES ('order_kind_check', 'Invalid order_kind was allowed');
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;

    -- Seed auth users (handle_new_user creates public.users with tenant_id NULL -> must NOT be blocked by trigger)
    INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    VALUES
        ('00000000-0000-0000-0000-000000000000', v_admin_cap, 'authenticated', 'authenticated',
         'cap-admin@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_emp_cap, 'authenticated', 'authenticated',
         'cap-emp@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_emp_extra, 'authenticated', 'authenticated',
         'cap-extra@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_admin_grace, 'authenticated', 'authenticated',
         'grace-admin@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_admin_expired, 'authenticated', 'authenticated',
         'expired-admin@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_admin_susp, 'authenticated', 'authenticated',
         'susp-admin@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
        ('00000000-0000-0000-0000-000000000000', v_platform_admin, 'authenticated', 'authenticated',
         'platform-owner@example.test', extensions.crypt('Pass1234!', extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());

    -- Attach admins (postgres bypasses trigger; cap tenant gets 2/2 users -> at cap)
    UPDATE public.users SET tenant_id = v_tenant_cap, role = 'super_admin', full_name = 'Cap Admin' WHERE id = v_admin_cap;
    UPDATE public.users SET tenant_id = v_tenant_cap, role = 'employee', full_name = 'Cap Emp 1' WHERE id = v_emp_cap;
    UPDATE public.users SET tenant_id = v_tenant_grace, role = 'super_admin', full_name = 'Grace Admin' WHERE id = v_admin_grace;
    UPDATE public.users SET tenant_id = v_tenant_expired, role = 'super_admin', full_name = 'Expired Admin' WHERE id = v_admin_expired;
    UPDATE public.users SET tenant_id = v_tenant_susp, role = 'super_admin', full_name = 'Susp Admin' WHERE id = v_admin_susp;
    UPDATE public.users SET tenant_id = v_tenant_unlim, role = 'super_admin', is_platform_admin = true, full_name = 'Platform Admin' WHERE id = v_platform_admin;
END $$;

-- ------------------------------------------------------------------------------
-- 2. Test as authenticated: Cap Admin (2/2 seats, healthy)
-- ------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd1111111-1111-1111-1111-111111111111', true);

DO $$
DECLARE
    v_status RECORD;
BEGIN
    -- tenant_seat_status() returns 2/2, starter, good_standing=true, in_grace=false
    SELECT * INTO v_status FROM public.tenant_seat_status();
    IF v_status.used <> 2 OR v_status.max <> 2 OR v_status.plan_tier <> 'starter'
       OR v_status.good_standing IS DISTINCT FROM true OR v_status.in_grace IS DISTINCT FROM false
    THEN
        INSERT INTO plan_assert_failures VALUES (
            'status_healthy_at_cap',
            format('Unexpected status: used=%s max=%s tier=%s good=%s grace=%s',
                v_status.used, v_status.max, v_status.plan_tier, v_status.good_standing, v_status.in_grace)
        );
    END IF;

    -- Direct invocation of trigger helper MUST fail
    BEGIN
        PERFORM * FROM public._tenant_seat_capacity_exceeded('c1111111-1111-1111-1111-111111111111'::uuid, NULL);
        INSERT INTO plan_assert_failures VALUES ('helper_direct_call', 'Direct call to _tenant_seat_capacity_exceeded succeeded');
    EXCEPTION WHEN insufficient_privilege OR OTHERS THEN
        IF SQLSTATE <> '42501' THEN
            INSERT INTO plan_assert_failures VALUES ('helper_direct_call', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;

    -- Editing an existing employee at cap MUST succeed (does not change tenant_id)
    BEGIN
        PERFORM public.admin_provision_employee(
            'cap-emp@example.test',
            NULL,
            'Cap Emp 1 Updated',
            'employee',
            'd1111111-1111-1111-1111-111111111112'::uuid,
            '{"job_title":"Senior Dev"}'::jsonb
        );
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO plan_assert_failures VALUES ('edit_at_cap_allowed', SQLSTATE || ' ' || SQLERRM);
    END;

    -- Creating a 3rd employee at cap (2/2) MUST fail with P0001
    BEGIN
        PERFORM public.admin_provision_employee(
            'cap-third@example.test',
            'StrongPass123!',
            'Cap Third User',
            'employee',
            NULL,
            '{}'::jsonb
        );
        INSERT INTO plan_assert_failures VALUES ('create_over_cap_blocked', '3rd user was created despite cap=2');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> 'P0001' OR SQLERRM NOT LIKE 'Seat limit reached%' THEN
            INSERT INTO plan_assert_failures VALUES ('create_over_cap_blocked', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;

    -- Tenant admin attempting to self-update tenants.plan_tier MUST fail
    BEGIN
        UPDATE public.tenants SET plan_tier = 'scale' WHERE id = 'c1111111-1111-1111-1111-111111111111'::uuid;
        INSERT INTO plan_assert_failures VALUES ('tenant_admin_cannot_change_plan_tier', 'Tenant admin changed plan_tier');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> '42501' THEN
            INSERT INTO plan_assert_failures VALUES ('tenant_admin_cannot_change_plan_tier', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;
    -- Tenant admin (non-platform-admin) calling apply_seat_addon_order MUST fail with 42501
    BEGIN
        PERFORM public.apply_seat_addon_order('e2222222-2222-2222-2222-222222222222'::uuid);
        INSERT INTO plan_assert_failures VALUES ('non_platform_apply_addon_denied', 'Non-platform-admin applied seat add-on');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> '42501' THEN
            INSERT INTO plan_assert_failures VALUES ('non_platform_apply_addon_denied', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;
END $$;
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', 'd2222222-2222-2222-2222-222222222221', true);

DO $$
DECLARE
    v_status RECORD;
BEGIN
    SELECT * INTO v_status FROM public.tenant_seat_status();
    IF v_status.in_grace IS DISTINCT FROM true OR v_status.good_standing IS DISTINCT FROM true THEN
        INSERT INTO plan_assert_failures VALUES (
            'status_in_grace',
            format('Expected in_grace=true good_standing=true, got grace=%s good=%s', v_status.in_grace, v_status.good_standing)
        );
    END IF;

    -- Creating a new employee during 7-day grace MUST still succeed
    BEGIN
        PERFORM public.admin_provision_employee(
            'grace-new@example.test',
            'StrongPass123!',
            'Grace New Emp',
            'employee',
            NULL,
            '{}'::jsonb
        );
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO plan_assert_failures VALUES ('create_during_grace_allowed', SQLSTATE || ' ' || SQLERRM);
    END;
END $$;

-- ------------------------------------------------------------------------------
-- 4. Test as authenticated: Expired Admin (expired 10 days ago -> past 7-day grace)
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', 'd3333333-3333-3333-3333-333333333331', true);

DO $$
DECLARE
    v_status RECORD;
BEGIN
    SELECT * INTO v_status FROM public.tenant_seat_status();
    IF v_status.in_grace IS DISTINCT FROM false OR v_status.good_standing IS DISTINCT FROM false THEN
        INSERT INTO plan_assert_failures VALUES (
            'status_expired_past_grace',
            format('Expected in_grace=false good_standing=false, got grace=%s good=%s', v_status.in_grace, v_status.good_standing)
        );
    END IF;

    -- Creating a new employee when expired past grace MUST fail with P0001
    BEGIN
        PERFORM public.admin_provision_employee(
            'expired-new@example.test',
            'StrongPass123!',
            'Expired New Emp',
            'employee',
            NULL,
            '{}'::jsonb
        );
        INSERT INTO plan_assert_failures VALUES ('create_when_expired_blocked', 'New user created despite expired subscription');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> 'P0001' OR SQLERRM NOT LIKE 'Subscription is not in good standing%' THEN
            INSERT INTO plan_assert_failures VALUES ('create_when_expired_blocked', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;

    -- Editing existing user on expired tenant MUST STILL BE ALLOWED (never lock out existing ops)
    BEGIN
        PERFORM public.admin_provision_employee(
            'expired-admin@example.test',
            NULL,
            'Expired Admin Updated',
            'super_admin',
            'd3333333-3333-3333-3333-333333333331'::uuid,
            '{}'::jsonb
        );
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO plan_assert_failures VALUES ('edit_when_expired_allowed', SQLSTATE || ' ' || SQLERRM);
    END;
END $$;

-- ------------------------------------------------------------------------------
-- 5. Test as authenticated: Suspended Legacy Admin (plan_tier NULL)
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', 'd4444444-4444-4444-4444-444444444441', true);

DO $$
DECLARE
    v_status RECORD;
BEGIN
    SELECT * INTO v_status FROM public.tenant_seat_status();
    IF v_status.plan_tier IS NOT NULL OR v_status.good_standing IS DISTINCT FROM false THEN
        INSERT INTO plan_assert_failures VALUES (
            'status_suspended_legacy',
            format('Expected plan_tier=NULL good_standing=false, got tier=%s good=%s', v_status.plan_tier, v_status.good_standing)
        );
    END IF;

    BEGIN
        PERFORM public.admin_provision_employee(
            'susp-new@example.test',
            'StrongPass123!',
            'Susp New Emp',
            'employee',
            NULL,
            '{}'::jsonb
        );
        INSERT INTO plan_assert_failures VALUES ('create_when_suspended_blocked', 'New user created despite suspended status');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> 'P0001' OR SQLERRM NOT LIKE 'Subscription is not in good standing%' THEN
            INSERT INTO plan_assert_failures VALUES ('create_when_suspended_blocked', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;
END $$;

-- ------------------------------------------------------------------------------
-- 6. Test apply_seat_addon_order as platform admin (once, twice idempotent, unlimited)
-- ------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd5555555-5555-5555-5555-555555555551', true);

DO $$
DECLARE
    v_res1   JSONB;
    v_res2   JSONB;
    v_res3   JSONB;
    v_max    INTEGER;
    v_status TEXT;
    v_app    TIMESTAMPTZ;
BEGIN
    -- First application: cap=2 + 3 seats = 5
    v_res1 := public.apply_seat_addon_order('e2222222-2222-2222-2222-222222222222'::uuid);
    SELECT max_employees INTO v_max FROM public.tenants WHERE id = 'c1111111-1111-1111-1111-111111111111'::uuid;
    SELECT payment_status, applied_at INTO v_status, v_app
    FROM public.subscription_orders WHERE id = 'e2222222-2222-2222-2222-222222222222'::uuid;

    IF (v_res1->>'already_applied')::boolean IS DISTINCT FROM false
       OR v_max IS DISTINCT FROM 5
       OR v_status IS DISTINCT FROM 'paid'
       OR v_app IS NULL
    THEN
        INSERT INTO plan_assert_failures VALUES (
            'apply_addon_once',
            format('Unexpected first apply: res=%s max=%s status=%s applied_at=%s', v_res1, v_max, v_status, v_app)
        );
    END IF;

    -- Second application (idempotent): MUST NOT double-count (max stays 5)
    v_res2 := public.apply_seat_addon_order('e2222222-2222-2222-2222-222222222222'::uuid);
    SELECT max_employees INTO v_max FROM public.tenants WHERE id = 'c1111111-1111-1111-1111-111111111111'::uuid;
    IF (v_res2->>'already_applied')::boolean IS DISTINCT FROM true OR v_max IS DISTINCT FROM 5 THEN
        INSERT INTO plan_assert_failures VALUES (
            'apply_addon_idempotent',
            format('Second apply double-counted or wrong flag: res=%s max=%s', v_res2, v_max)
        );
    END IF;

    -- Unlimited tenant (max_employees IS NULL): MUST stay NULL
    v_res3 := public.apply_seat_addon_order('e3333333-3333-3333-3333-333333333333'::uuid);
    SELECT max_employees INTO v_max FROM public.tenants WHERE id = 'c5555555-5555-5555-5555-555555555555'::uuid;
    IF v_max IS NOT NULL OR (v_res3->>'success')::boolean IS DISTINCT FROM true THEN
        INSERT INTO plan_assert_failures VALUES (
            'apply_addon_unlimited_preserved',
            format('Unlimited tenant lost NULL max_employees: res=%s max=%s', v_res3, v_max)
        );
    END IF;

    -- Already-expired pending seat_addon MUST be rejected with 22023 (no seat change, stays pending)
    BEGIN
        PERFORM public.apply_seat_addon_order('e4444444-4444-4444-4444-444444444444'::uuid);
        INSERT INTO plan_assert_failures VALUES ('apply_expired_addon_rejected', 'Expired seat add-on was applied');
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> '22023' THEN
            INSERT INTO plan_assert_failures VALUES ('apply_expired_addon_rejected', SQLSTATE || ' ' || SQLERRM);
        END IF;
    END;

    SELECT max_employees INTO v_max FROM public.tenants WHERE id = 'c1111111-1111-1111-1111-111111111111'::uuid;
    SELECT payment_status, applied_at INTO v_status, v_app
    FROM public.subscription_orders WHERE id = 'e4444444-4444-4444-4444-444444444444'::uuid;
    IF v_max IS DISTINCT FROM 5 OR v_status IS DISTINCT FROM 'pending' OR v_app IS NOT NULL THEN
        INSERT INTO plan_assert_failures VALUES (
            'apply_expired_addon_no_side_effects',
            format('Expired add-on mutated state: max=%s status=%s applied_at=%s', v_max, v_status, v_app)
        );
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 7. Verify anon cannot execute tenant_seat_status() or apply_seat_addon_order()
-- ------------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
    PERFORM * FROM public.tenant_seat_status();
    INSERT INTO plan_assert_failures VALUES ('anon_denied_seat_status', 'anon was allowed to execute tenant_seat_status()');
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END $$;

DO $$
BEGIN
    PERFORM public.apply_seat_addon_order('e2222222-2222-2222-2222-222222222222'::uuid);
    INSERT INTO plan_assert_failures VALUES ('anon_denied_apply_addon', 'anon was allowed to execute apply_seat_addon_order()');
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END $$;

-- ------------------------------------------------------------------------------
-- 8. Test defence-in-depth trigger under service_role bypass
-- ------------------------------------------------------------------------------
RESET ROLE;

-- Verify service_role bypasses trg_enforce_tenant_seat_limit cleanly
SET LOCAL ROLE service_role;
DO $$
BEGIN
    UPDATE public.users
    SET tenant_id = 'c1111111-1111-1111-1111-111111111111'::uuid
    WHERE id = 'd1111111-1111-1111-1111-111111111113'::uuid;
EXCEPTION WHEN OTHERS THEN
    INSERT INTO plan_assert_failures VALUES ('service_role_bypass', SQLSTATE || ' ' || SQLERRM);
END $$;

RESET ROLE;

-- Final assertion gate
DO $$
DECLARE
    v_count INTEGER;
    v_summary TEXT;
BEGIN
    SELECT count(*), string_agg(check_name || ': ' || detail, E'\n')
      INTO v_count, v_summary
    FROM plan_assert_failures;

    IF v_count > 0 THEN
        RAISE EXCEPTION E'PR C SQL proof test failed (% failure(s)):\n%', v_count, v_summary;
    END IF;
END $$;

ROLLBACK;
