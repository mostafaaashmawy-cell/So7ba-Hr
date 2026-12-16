-- ==============================================================================
-- Migration: 20261215120000_plan_tiers_and_enforcement.sql
-- Purpose (PR C — Business: Plans, Extra Seats & Enforcement):
--   1. Add nullable `plan_tier` column ('starter'|'growth'|'scale'|'business')
--      to `public.tenants`, `public.tenant_invitations`, and `public.subscription_orders`
--      with NO backfill (legacy tenants keep plan_tier IS NULL).
--   2. Add extra-seat & linked seat add-on order columns (nullable, additive) to
--      `public.subscription_orders` (order_kind, parent_order_id, extra_seats,
--      extra_seat_unit_price, idempotent starts_at/expires_at) and
--      `public.tenant_invitations` (extra_seats, extra_seat_unit_price).
--   3. Lock `plan_tier` in `public.guard_tenant_privileged_columns()` so tenant
--      admins cannot self-upgrade their plan tier.
--   4. Add defence-in-depth seat-limit trigger `trg_enforce_tenant_seat_limit`
--      on `public.users` (BEFORE INSERT OR UPDATE OF tenant_id), bypassing
--      service_role/postgres, skipping NULL tenant_id and non-tenant edits.
--   5. Add `public.tenant_seat_status()` (STABLE SECURITY DEFINER, authenticated
--      only) returning live seat usage, plan_tier, and 7-day grace standing.
--   6. Minimal edit to `public.admin_provision_employee`: check subscription
--      good standing (active + within 7-day grace) when creating a new user;
--      rest of function is byte-identical to 20261207_rpc_and_tenant_creation_hardening.sql.
--
-- IMPORTANT:
--   - Fully idempotent, additive, and reversible.
--   - Do NOT touch claim_activation_token, create_tenant_and_bootstrap, or any
--     n8n / revoked RPCs.
--   - Rollback: supabase/rollback/20261215120000_plan_tiers_and_enforcement.rollback.sql
--   - Proof test: supabase/tests/plan_tiers_and_enforcement.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Nullable `plan_tier` on tenants, tenant_invitations, subscription_orders
--    (NO backfill UPDATEs — legacy tenants intentionally keep plan_tier NULL)
-- ------------------------------------------------------------------------------
ALTER TABLE public.tenants
    ADD COLUMN IF NOT EXISTS plan_tier TEXT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'tenants_plan_tier_check'
          AND conrelid = 'public.tenants'::regclass
    ) THEN
        ALTER TABLE public.tenants
            ADD CONSTRAINT tenants_plan_tier_check
            CHECK (plan_tier IS NULL OR plan_tier IN ('starter', 'growth', 'scale', 'business'));
    END IF;
END $$;

ALTER TABLE public.tenant_invitations
    ADD COLUMN IF NOT EXISTS plan_tier TEXT NULL,
    ADD COLUMN IF NOT EXISTS extra_seats INTEGER NULL,
    ADD COLUMN IF NOT EXISTS extra_seat_unit_price NUMERIC(12, 2) NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'tenant_invitations_plan_tier_check'
          AND conrelid = 'public.tenant_invitations'::regclass
    ) THEN
        ALTER TABLE public.tenant_invitations
            ADD CONSTRAINT tenant_invitations_plan_tier_check
            CHECK (plan_tier IS NULL OR plan_tier IN ('starter', 'growth', 'scale', 'business'));
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'tenant_invitations_extra_seats_check'
          AND conrelid = 'public.tenant_invitations'::regclass
    ) THEN
        ALTER TABLE public.tenant_invitations
            ADD CONSTRAINT tenant_invitations_extra_seats_check
            CHECK (extra_seats IS NULL OR extra_seats >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'tenant_invitations_extra_seat_unit_price_check'
          AND conrelid = 'public.tenant_invitations'::regclass
    ) THEN
        ALTER TABLE public.tenant_invitations
            ADD CONSTRAINT tenant_invitations_extra_seat_unit_price_check
            CHECK (extra_seat_unit_price IS NULL OR extra_seat_unit_price >= 0);
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. Extra seats & linked seat add-on orders on `public.subscription_orders`
--    (additive, nullable, reusing existing starts_at / expires_at columns)
-- ------------------------------------------------------------------------------
ALTER TABLE public.subscription_orders
    ADD COLUMN IF NOT EXISTS plan_tier TEXT NULL,
    ADD COLUMN IF NOT EXISTS order_kind TEXT DEFAULT 'subscription',
    ADD COLUMN IF NOT EXISTS parent_order_id UUID NULL REFERENCES public.subscription_orders(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS extra_seats INTEGER NULL,
    ADD COLUMN IF NOT EXISTS extra_seat_unit_price NUMERIC(12, 2) NULL,
    ADD COLUMN IF NOT EXISTS starts_at DATE,
    ADD COLUMN IF NOT EXISTS expires_at DATE,
    ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'subscription_orders_plan_tier_check'
          AND conrelid = 'public.subscription_orders'::regclass
    ) THEN
        ALTER TABLE public.subscription_orders
            ADD CONSTRAINT subscription_orders_plan_tier_check
            CHECK (plan_tier IS NULL OR plan_tier IN ('starter', 'growth', 'scale', 'business'));
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'subscription_orders_order_kind_check'
          AND conrelid = 'public.subscription_orders'::regclass
    ) THEN
        ALTER TABLE public.subscription_orders
            ADD CONSTRAINT subscription_orders_order_kind_check
            CHECK (order_kind IN ('subscription', 'seat_addon'));
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'subscription_orders_extra_seats_check'
          AND conrelid = 'public.subscription_orders'::regclass
    ) THEN
        ALTER TABLE public.subscription_orders
            ADD CONSTRAINT subscription_orders_extra_seats_check
            CHECK (extra_seats >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'subscription_orders_extra_seat_unit_price_check'
          AND conrelid = 'public.subscription_orders'::regclass
    ) THEN
        ALTER TABLE public.subscription_orders
            ADD CONSTRAINT subscription_orders_extra_seat_unit_price_check
            CHECK (extra_seat_unit_price >= 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_subscription_orders_parent_order_id
    ON public.subscription_orders (parent_order_id)
    WHERE parent_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscription_orders_seat_addon_expiry
    ON public.subscription_orders (tenant_id, expires_at)
    WHERE order_kind = 'seat_addon' AND payment_status = 'paid';

-- ------------------------------------------------------------------------------
-- 3. Protect `tenants.plan_tier` in `guard_tenant_privileged_columns()`
--    so tenant super_admins cannot self-upgrade their tier.
-- ------------------------------------------------------------------------------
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
    'plan_tier',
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

-- ------------------------------------------------------------------------------
-- 4. Defence-in-depth seat-limit trigger on `public.users`
--    Two-function pattern:
--      a) `_tenant_seat_capacity_exceeded` (SECURITY DEFINER, trigger-only)
--         locks `public.tenants` FOR UPDATE and counts active users ignoring RLS.
--      b) `enforce_tenant_seat_limit` (SECURITY INVOKER) bypasses service_role /
--         postgres, skips NULL tenant_id (handle_new_user) and non-tenant edits,
--         and raises P0001 when seat cap is reached.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._tenant_seat_capacity_exceeded(
    p_tenant_id UUID,
    p_exclude_user_id UUID DEFAULT NULL
)
RETURNS TABLE (
    exceeded BOOLEAN,
    active_count INTEGER,
    max_seats INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_max_employees INTEGER;
    v_active_count  INTEGER;
BEGIN
    IF pg_trigger_depth() = 0 THEN
        RAISE EXCEPTION 'Direct invocation of _tenant_seat_capacity_exceeded is forbidden'
            USING ERRCODE = '42501';
    END IF;

    SELECT t.max_employees
      INTO v_max_employees
    FROM public.tenants AS t
    WHERE t.id = p_tenant_id
    FOR UPDATE;

    IF NOT FOUND OR v_max_employees IS NULL THEN
        RETURN QUERY SELECT false, 0, v_max_employees;
        RETURN;
    END IF;

    SELECT count(*)::int
      INTO v_active_count
    FROM public.users AS u
    WHERE u.tenant_id = p_tenant_id
      AND COALESCE((to_jsonb(u)->>'is_active')::boolean, true) = true
      AND (p_exclude_user_id IS NULL OR u.id <> p_exclude_user_id);

    RETURN QUERY SELECT (v_active_count >= v_max_employees), v_active_count, v_max_employees;
END;
$$;

REVOKE ALL ON FUNCTION public._tenant_seat_capacity_exceeded(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._tenant_seat_capacity_exceeded(UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.enforce_tenant_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_exceeded     BOOLEAN := false;
    v_active_count INTEGER := 0;
    v_max_seats    INTEGER := NULL;
BEGIN
    -- Bypass server-side administrative & auth roles (service_role, postgres, migrations,
    -- onboarding SECURITY DEFINER RPCs, and admin_provision_employee which checks seats itself).
    IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
       OR COALESCE((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), false)
    THEN
        RETURN NEW;
    END IF;

    -- Skip handle_new_user / unattached profiles
    IF NEW.tenant_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- Skip UPDATEs that do not move a user into a different tenant (editing at-cap employees stays allowed)
    IF TG_OP = 'UPDATE' AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id THEN
        RETURN NEW;
    END IF;

    -- Skip inactive users
    IF COALESCE((to_jsonb(NEW)->>'is_active')::boolean, true) = false THEN
        RETURN NEW;
    END IF;

    SELECT c.exceeded, c.active_count, c.max_seats
      INTO v_exceeded, v_active_count, v_max_seats
    FROM public._tenant_seat_capacity_exceeded(
        NEW.tenant_id,
        CASE WHEN TG_OP = 'UPDATE' THEN NEW.id ELSE NULL END
    ) AS c;

    IF v_exceeded THEN
        RAISE EXCEPTION 'Seat limit reached (% / % seats). Upgrade your subscription to add more employees. / تم الوصول للحد الأقصى للمقاعد المتاحة (% من %). يرجى ترقية الباقة لإضافة موظفين جدد.',
            v_active_count, v_max_seats, v_active_count, v_max_seats
            USING ERRCODE = 'P0001';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_tenant_seat_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_tenant_seat_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_tenant_seat_limit ON public.users;
CREATE TRIGGER trg_enforce_tenant_seat_limit
    BEFORE INSERT OR UPDATE OF tenant_id ON public.users
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_tenant_seat_limit();

-- ------------------------------------------------------------------------------
-- 5. `public.tenant_seat_status()` — authenticated tenant standing & seat quota
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tenant_seat_status()
RETURNS TABLE (
    used INTEGER,
    max INTEGER,
    plan_tier TEXT,
    subscription_status TEXT,
    subscription_expires_at TIMESTAMPTZ,
    in_grace BOOLEAN,
    good_standing BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID := auth.uid();
    v_tenant_id UUID;
    v_used      INTEGER := 0;
    v_tenant    RECORD;
    v_status    TEXT;
    v_in_grace  BOOLEAN := false;
    v_good      BOOLEAN := false;
BEGIN
    IF v_caller_id IS NULL THEN
        RETURN;
    END IF;

    SELECT u.tenant_id
      INTO v_tenant_id
    FROM public.users AS u
    WHERE u.id = v_caller_id;

    IF v_tenant_id IS NULL THEN
        RETURN;
    END IF;

    SELECT
        t.max_employees,
        t.plan_tier,
        t.subscription_status,
        t.subscription_expires_at
      INTO v_tenant
    FROM public.tenants AS t
    WHERE t.id = v_tenant_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    SELECT count(*)::int
      INTO v_used
    FROM public.users AS u
    WHERE u.tenant_id = v_tenant_id
      AND COALESCE((to_jsonb(u)->>'is_active')::boolean, true) = true;

    v_status := lower(trim(COALESCE(v_tenant.subscription_status, 'active')));

    v_in_grace := (
        v_status = 'active'
        AND v_tenant.subscription_expires_at IS NOT NULL
        AND v_tenant.subscription_expires_at <= now()
        AND v_tenant.subscription_expires_at + INTERVAL '7 days' > now()
    );

    v_good := (
        v_status = 'active'
        AND (
            v_tenant.subscription_expires_at IS NULL
            OR v_tenant.subscription_expires_at + INTERVAL '7 days' > now()
        )
    );

    RETURN QUERY SELECT
        v_used,
        v_tenant.max_employees,
        v_tenant.plan_tier,
        v_status,
        v_tenant.subscription_expires_at,
        v_in_grace,
        v_good;
END;
$$;

REVOKE ALL ON FUNCTION public.tenant_seat_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tenant_seat_status() TO authenticated;

-- ------------------------------------------------------------------------------
-- 6. `public.admin_provision_employee`: minimal edit adding subscription
--    good-standing check when creating a new user (v_is_creating = true).
--    Rest of function is byte-identical to 20261207_rpc_and_tenant_creation_hardening.sql.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_provision_employee(
    p_email        TEXT,
    p_password     TEXT,
    p_full_name    TEXT,
    p_role         TEXT DEFAULT 'employee',
    p_user_id      UUID DEFAULT NULL,
    p_profile_data JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id                  UUID;
    v_caller_role                TEXT;
    v_caller_tenant_id           UUID;
    v_target_tenant_id           UUID;
    v_target_user_id             UUID;
    v_email_owner_id             UUID;
    v_existing_tenant_id         UUID;
    v_existing_is_platform_admin BOOLEAN := false;
    v_is_creating                BOOLEAN := false;
    v_exists_in_auth             BOOLEAN := false;
    v_max_employees              INTEGER;
    v_subscription_status        TEXT;
    v_subscription_expires_at    TIMESTAMPTZ;
    v_active_user_count          INTEGER;
    v_clean_email                TEXT;
    v_clean_password             TEXT;
    v_clean_role                 TEXT;
    v_enc_pass                   TEXT;
    v_dept_id                    UUID;
    v_mgr_id                     UUID;
    v_shift_id                   UUID;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: user not authenticated / غير مصرح: يرجى تسجيل الدخول'
            USING ERRCODE = '42501';
    END IF;

    SELECT u.role::text, u.tenant_id
      INTO v_caller_role, v_caller_tenant_id
    FROM public.users AS u
    WHERE u.id = v_caller_id;

    IF v_caller_role IS DISTINCT FROM 'super_admin' OR v_caller_tenant_id IS NULL THEN
        RAISE EXCEPTION 'Permission denied: only a tenant super_admin can provision employees / غير مصرح: هذه العملية متاحة فقط للمسؤول الرئيسي للشركة'
            USING ERRCODE = '42501';
    END IF;

    -- Target tenant is ALWAYS the caller's tenant. Reject cross-tenant spoofing.
    IF p_profile_data IS NOT NULL
       AND (p_profile_data ? 'tenant_id')
       AND NULLIF(trim(p_profile_data->>'tenant_id'), '') IS NOT NULL
       AND (p_profile_data->>'tenant_id')::uuid IS DISTINCT FROM v_caller_tenant_id
    THEN
        RAISE EXCEPTION 'Security violation: cannot assign or move a user to another company / مخالفة أمنية: لا يمكن تعيين أو نقل مستخدم لشركة أخرى'
            USING ERRCODE = '42501';
    END IF;
    v_target_tenant_id := v_caller_tenant_id;

    v_clean_email := lower(trim(COALESCE(p_email, '')));
    IF v_clean_email = '' OR position('@' IN v_clean_email) = 0 THEN
        RAISE EXCEPTION 'Valid email address is required / يرجى إدخال بريد إلكتروني صالح'
            USING ERRCODE = '22023';
    END IF;

    v_clean_role := lower(trim(COALESCE(p_role, 'employee')));
    IF v_clean_role NOT IN ('employee', 'manager', 'super_admin') THEN
        RAISE EXCEPTION 'Invalid employee role / الدور الوظيفي غير صالح'
            USING ERRCODE = '22023';
    END IF;

    v_clean_password := NULLIF(trim(COALESCE(p_password, '')), '');
    IF v_clean_password IS NOT NULL AND length(v_clean_password) < 8 THEN
        RAISE EXCEPTION 'Password must be at least 8 characters long / يجب ألا تقل كلمة المرور عن 8 خانات'
            USING ERRCODE = '22023';
    END IF;

    -- Validate relational IDs belong to caller's tenant if supplied
    v_dept_id  := NULLIF(trim(COALESCE(p_profile_data->>'department_id', '')), '')::uuid;
    v_mgr_id   := NULLIF(trim(COALESCE(p_profile_data->>'manager_id', '')), '')::uuid;
    v_shift_id := NULLIF(trim(COALESCE(p_profile_data->>'shift_id', '')), '')::uuid;

    IF v_dept_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.departments d WHERE d.id = v_dept_id AND d.tenant_id = v_target_tenant_id
    ) THEN
        RAISE EXCEPTION 'Invalid department for this company / القسم غير تابع لهذه الشركة'
            USING ERRCODE = '42501';
    END IF;

    IF v_shift_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.shifts s WHERE s.id = v_shift_id AND s.tenant_id = v_target_tenant_id
    ) THEN
        RAISE EXCEPTION 'Invalid shift for this company / الوردية غير تابعة لهذه الشركة'
            USING ERRCODE = '42501';
    END IF;

    IF v_mgr_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.users m WHERE m.id = v_mgr_id AND m.tenant_id = v_target_tenant_id
    ) THEN
        RAISE EXCEPTION 'Invalid manager for this company / المدير المباشر غير تابع لهذه الشركة'
            USING ERRCODE = '42501';
    END IF;

    -- Anti-takeover ownership verification before ANY read/write on auth.users
    IF p_user_id IS NOT NULL THEN
        SELECT u.tenant_id, COALESCE(u.is_platform_admin, false)
          INTO v_existing_tenant_id, v_existing_is_platform_admin
        FROM public.users AS u
        WHERE u.id = p_user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Target user not found / المستخدم غير موجود'
                USING ERRCODE = '42501';
        END IF;

        IF v_existing_is_platform_admin OR v_existing_tenant_id IS DISTINCT FROM v_target_tenant_id THEN
            RAISE EXCEPTION 'Security violation: cannot modify a user outside your company or a platform admin / مخالفة أمنية: لا يمكن تعديل مستخدم خارج شركتك أو مدير منصة'
                USING ERRCODE = '42501';
        END IF;

        -- Never allow hijacking an email owned by another auth.users row
        SELECT au.id INTO v_email_owner_id
        FROM auth.users AS au
        WHERE lower(au.email) = v_clean_email
          AND au.id <> p_user_id
        LIMIT 1;

        IF v_email_owner_id IS NOT NULL THEN
            RAISE EXCEPTION 'This email is already in use by another account / هذا البريد الإلكتروني مستخدم بالفعل لحساب آخر'
                USING ERRCODE = '23505';
        END IF;

        v_target_user_id := p_user_id;
        v_is_creating := false;
        SELECT EXISTS (SELECT 1 FROM auth.users AS au WHERE au.id = v_target_user_id)
          INTO v_exists_in_auth;
    ELSE
        SELECT au.id INTO v_email_owner_id
        FROM auth.users AS au
        WHERE lower(au.email) = v_clean_email
        LIMIT 1;

        IF v_email_owner_id IS NOT NULL THEN
            SELECT u.tenant_id, COALESCE(u.is_platform_admin, false)
              INTO v_existing_tenant_id, v_existing_is_platform_admin
            FROM public.users AS u
            WHERE u.id = v_email_owner_id;

            IF NOT FOUND
               OR v_existing_is_platform_admin
               OR v_existing_tenant_id IS DISTINCT FROM v_target_tenant_id
            THEN
                RAISE EXCEPTION 'Security violation: an account with this email already exists outside your company or as a platform admin / مخالفة أمنية: هذا البريد مسجل بالفعل خارج شركتك أو كمدير منصة'
                    USING ERRCODE = '42501';
            END IF;

            -- Existing user in the SAME tenant (not platform admin): allow update
            v_target_user_id := v_email_owner_id;
            v_is_creating := false;
            v_exists_in_auth := true;
        ELSE
            v_target_user_id := gen_random_uuid();
            v_is_creating := true;
            v_exists_in_auth := false;
        END IF;
    END IF;

    -- Enforce subscription standing, seat limit, and password requirement when creating a new user
    IF v_is_creating THEN
        IF v_clean_password IS NULL THEN
            RAISE EXCEPTION 'Password is required (minimum 8 characters) / كلمة المرور مطلوبة (8 خانات على الأقل)'
                USING ERRCODE = '22023';
        END IF;

        SELECT t.max_employees, t.subscription_status, t.subscription_expires_at
          INTO v_max_employees, v_subscription_status, v_subscription_expires_at
        FROM public.tenants AS t
        WHERE t.id = v_target_tenant_id
        FOR UPDATE;

        IF COALESCE(lower(trim(v_subscription_status)), 'active') <> 'active'
           OR (
               v_subscription_expires_at IS NOT NULL
               AND v_subscription_expires_at + INTERVAL '7 days' <= now()
           )
        THEN
            RAISE EXCEPTION 'Subscription is not in good standing (%). Renew your subscription to add new employees. / الاشتراك غير سارٍ حالياً (%). يرجى تجديد الاشتراك لإضافة موظفين جدد.',
                CASE
                    WHEN COALESCE(lower(trim(v_subscription_status)), 'active') <> 'active'
                        THEN COALESCE(v_subscription_status, 'expired')
                    ELSE 'expired'
                END,
                CASE
                    WHEN COALESCE(lower(trim(v_subscription_status)), 'active') <> 'active'
                        THEN COALESCE(v_subscription_status, 'expired')
                    ELSE 'expired'
                END
                USING ERRCODE = 'P0001';
        END IF;

        SELECT count(*)::int INTO v_active_user_count
        FROM public.users AS u
        WHERE u.tenant_id = v_target_tenant_id
          AND COALESCE((to_jsonb(u)->>'is_active')::boolean, true) = true;

        IF v_max_employees IS NOT NULL AND v_active_user_count >= v_max_employees THEN
            RAISE EXCEPTION 'Seat limit reached (% / % seats). Upgrade your subscription to add more employees. / تم الوصول للحد الأقصى للمقاعد المتاحة (% من %). يرجى ترقية الباقة لإضافة موظفين جدد.',
                v_active_user_count, v_max_employees, v_active_user_count, v_max_employees
                USING ERRCODE = 'P0001';
        END IF;
    END IF;

    IF v_exists_in_auth THEN
        IF v_clean_password IS NOT NULL THEN
            v_enc_pass := extensions.crypt(v_clean_password, extensions.gen_salt('bf'));
            UPDATE auth.users
            SET encrypted_password = v_enc_pass,
                email = v_clean_email,
                email_confirmed_at = COALESCE(email_confirmed_at, now()),
                raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) ||
                    jsonb_build_object('full_name', p_full_name, 'role', v_clean_role),
                updated_at = now()
            WHERE id = v_target_user_id;
        ELSE
            UPDATE auth.users
            SET email = v_clean_email,
                email_confirmed_at = COALESCE(email_confirmed_at, now()),
                raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) ||
                    jsonb_build_object('full_name', p_full_name, 'role', v_clean_role),
                updated_at = now()
            WHERE id = v_target_user_id;
        END IF;

        IF EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_target_user_id) THEN
            UPDATE auth.identities
            SET identity_data = jsonb_build_object(
                    'sub', v_target_user_id::text,
                    'email', v_clean_email,
                    'full_name', p_full_name
                ),
                updated_at = now()
            WHERE user_id = v_target_user_id;
        ELSE
            INSERT INTO auth.identities (
                id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
            )
            VALUES (
                gen_random_uuid(),
                v_target_user_id::text,
                v_target_user_id,
                jsonb_build_object('sub', v_target_user_id::text, 'email', v_clean_email, 'full_name', p_full_name),
                'email',
                now(),
                now(),
                now()
            );
        END IF;
    ELSE
        IF v_clean_password IS NULL THEN
            RAISE EXCEPTION 'Password is required (minimum 8 characters) / كلمة المرور مطلوبة (8 خانات على الأقل)'
                USING ERRCODE = '22023';
        END IF;

        v_enc_pass := extensions.crypt(v_clean_password, extensions.gen_salt('bf', 10));

        INSERT INTO auth.users (
            instance_id,
            id,
            aud,
            role,
            email,
            encrypted_password,
            email_confirmed_at,
            confirmation_token,
            recovery_token,
            email_change_token_new,
            email_change,
            email_change_token_current,
            phone_change,
            phone_change_token,
            reauthentication_token,
            raw_app_meta_data,
            raw_user_meta_data,
            created_at,
            updated_at
        )
        VALUES (
            '00000000-0000-0000-0000-000000000000',
            v_target_user_id,
            'authenticated',
            'authenticated',
            v_clean_email,
            v_enc_pass,
            now(),
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '{"provider": "email", "providers": ["email"]}'::jsonb,
            jsonb_build_object('full_name', p_full_name, 'role', v_clean_role),
            now(),
            now()
        );

        INSERT INTO auth.identities (
            id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
        )
        VALUES (
            gen_random_uuid(),
            v_target_user_id::text,
            v_target_user_id,
            jsonb_build_object('sub', v_target_user_id::text, 'email', v_clean_email, 'full_name', p_full_name),
            'email',
            now(),
            now(),
            now()
        );
    END IF;

    -- Upsert HR profile in public.users strictly pinned to v_target_tenant_id
    INSERT INTO public.users (
        id,
        tenant_id,
        email,
        full_name,
        full_name_ar,
        full_name_en,
        role,
        mobile,
        national_id,
        id_number,
        id_expiry_date,
        birth_date,
        age,
        address,
        qualification,
        emergency_contact_phone,
        emergency_contact_relation,
        military_status,
        job_title,
        department_id,
        manager_id,
        hire_date,
        contract_type,
        probation_period,
        probation_end_date,
        contract_end_date,
        annual_leave_allowance,
        shift_id,
        is_remote,
        is_flexible,
        required_daily_hours,
        kpi_unit,
        basic_salary,
        commission_rate,
        income_tax_rate,
        social_insurance,
        health_insurance,
        insurance_number,
        payout_method,
        bank_name,
        bank_account_number,
        iban,
        wallet_phone_number,
        instapay_handle,
        fawry_mobile_number,
        national_id_front_url,
        national_id_back_url,
        criminal_record_url,
        graduation_cert_url,
        military_cert_url,
        insurance_print_url,
        created_at,
        updated_at
    )
    VALUES (
        v_target_user_id,
        v_target_tenant_id,
        v_clean_email,
        p_full_name,
        NULLIF(p_profile_data->>'full_name_ar', ''),
        NULLIF(p_profile_data->>'full_name_en', ''),
        v_clean_role::user_role,
        NULLIF(p_profile_data->>'mobile', ''),
        NULLIF(p_profile_data->>'national_id', ''),
        NULLIF(COALESCE(p_profile_data->>'id_number', p_profile_data->>'national_id'), ''),
        NULLIF(p_profile_data->>'id_expiry_date', '')::date,
        NULLIF(p_profile_data->>'birth_date', '')::date,
        NULLIF(p_profile_data->>'age', '')::integer,
        NULLIF(p_profile_data->>'address', ''),
        NULLIF(p_profile_data->>'qualification', ''),
        NULLIF(p_profile_data->>'emergency_contact_phone', ''),
        NULLIF(p_profile_data->>'emergency_contact_relation', ''),
        COALESCE(NULLIF(p_profile_data->>'military_status', ''), 'not_applicable'),
        NULLIF(p_profile_data->>'job_title', ''),
        v_dept_id,
        v_mgr_id,
        NULLIF(p_profile_data->>'hire_date', '')::date,
        COALESCE(NULLIF(p_profile_data->>'contract_type', ''), 'Full-Time'),
        COALESCE((p_profile_data->>'probation_period')::integer, 3),
        NULLIF(p_profile_data->>'probation_end_date', '')::date,
        NULLIF(p_profile_data->>'contract_end_date', '')::date,
        COALESCE((p_profile_data->>'annual_leave_allowance')::integer, 21),
        v_shift_id,
        COALESCE((p_profile_data->>'is_remote')::boolean, false),
        COALESCE((p_profile_data->>'is_flexible')::boolean, false),
        COALESCE((p_profile_data->>'required_daily_hours')::numeric, 8),
        COALESCE(NULLIF(p_profile_data->>'kpi_unit', ''), 'tasks'),
        COALESCE((p_profile_data->>'basic_salary')::numeric, 0),
        COALESCE((p_profile_data->>'commission_rate')::numeric, 0),
        COALESCE((p_profile_data->>'income_tax_rate')::numeric, 0),
        COALESCE((p_profile_data->>'social_insurance')::numeric, 0),
        COALESCE((p_profile_data->>'health_insurance')::numeric, 0),
        NULLIF(p_profile_data->>'insurance_number', ''),
        COALESCE(NULLIF(p_profile_data->>'payout_method', ''), 'cash'),
        NULLIF(p_profile_data->>'bank_name', ''),
        NULLIF(p_profile_data->>'bank_account_number', ''),
        NULLIF(p_profile_data->>'iban', ''),
        NULLIF(p_profile_data->>'wallet_phone_number', ''),
        NULLIF(p_profile_data->>'instapay_handle', ''),
        NULLIF(p_profile_data->>'fawry_mobile_number', ''),
        NULLIF(p_profile_data->>'national_id_front_url', ''),
        NULLIF(p_profile_data->>'national_id_back_url', ''),
        NULLIF(p_profile_data->>'criminal_record_url', ''),
        NULLIF(p_profile_data->>'graduation_cert_url', ''),
        NULLIF(p_profile_data->>'military_cert_url', ''),
        NULLIF(p_profile_data->>'insurance_print_url', ''),
        now(),
        now()
    )
    ON CONFLICT (id) DO UPDATE SET
        -- handle_new_user() pre-creates this row with tenant_id NULL when the auth.users
        -- row is inserted, so the conflict path MUST set tenant_id (always the caller's).
        tenant_id                  = EXCLUDED.tenant_id,
        full_name                  = EXCLUDED.full_name,
        full_name_ar               = EXCLUDED.full_name_ar,
        full_name_en               = EXCLUDED.full_name_en,
        email                      = EXCLUDED.email,
        role                       = EXCLUDED.role,
        mobile                     = EXCLUDED.mobile,
        national_id                = EXCLUDED.national_id,
        id_number                  = EXCLUDED.id_number,
        id_expiry_date             = EXCLUDED.id_expiry_date,
        birth_date                 = EXCLUDED.birth_date,
        age                        = EXCLUDED.age,
        address                    = EXCLUDED.address,
        qualification              = EXCLUDED.qualification,
        emergency_contact_phone    = EXCLUDED.emergency_contact_phone,
        emergency_contact_relation = EXCLUDED.emergency_contact_relation,
        military_status            = EXCLUDED.military_status,
        job_title                  = EXCLUDED.job_title,
        department_id              = EXCLUDED.department_id,
        manager_id                 = EXCLUDED.manager_id,
        hire_date                  = EXCLUDED.hire_date,
        contract_type              = EXCLUDED.contract_type,
        probation_period           = EXCLUDED.probation_period,
        probation_end_date         = EXCLUDED.probation_end_date,
        contract_end_date          = EXCLUDED.contract_end_date,
        annual_leave_allowance     = EXCLUDED.annual_leave_allowance,
        shift_id                   = EXCLUDED.shift_id,
        is_remote                  = EXCLUDED.is_remote,
        is_flexible                = EXCLUDED.is_flexible,
        required_daily_hours       = EXCLUDED.required_daily_hours,
        kpi_unit                   = COALESCE(NULLIF(p_profile_data->>'kpi_unit', ''), public.users.kpi_unit, 'tasks'),
        basic_salary               = EXCLUDED.basic_salary,
        commission_rate            = EXCLUDED.commission_rate,
        income_tax_rate            = EXCLUDED.income_tax_rate,
        social_insurance           = EXCLUDED.social_insurance,
        health_insurance           = EXCLUDED.health_insurance,
        insurance_number           = EXCLUDED.insurance_number,
        payout_method              = EXCLUDED.payout_method,
        bank_name                  = EXCLUDED.bank_name,
        bank_account_number        = EXCLUDED.bank_account_number,
        iban                       = EXCLUDED.iban,
        wallet_phone_number        = EXCLUDED.wallet_phone_number,
        instapay_handle            = EXCLUDED.instapay_handle,
        fawry_mobile_number        = EXCLUDED.fawry_mobile_number,
        national_id_front_url      = EXCLUDED.national_id_front_url,
        national_id_back_url       = EXCLUDED.national_id_back_url,
        criminal_record_url        = EXCLUDED.criminal_record_url,
        graduation_cert_url        = EXCLUDED.graduation_cert_url,
        military_cert_url          = EXCLUDED.military_cert_url,
        insurance_print_url        = EXCLUDED.insurance_print_url,
        updated_at                 = now();

    RETURN jsonb_build_object(
        'success', true,
        'user_id', v_target_user_id,
        'email', v_clean_email
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_provision_employee(TEXT, TEXT, TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_provision_employee(TEXT, TEXT, TEXT, TEXT, UUID, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. `public.apply_seat_addon_order(p_order_id UUID)` — atomic, idempotent
--    platform-admin RPC to mark a seat_addon order Paid and increment
--    tenants.max_employees in a single transaction (preserves NULL / unlimited).
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_seat_addon_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id         UUID := auth.uid();
    v_is_platform_admin BOOLEAN := false;
    v_order             RECORD;
    v_tenant            RECORD;
    v_new_max           INTEGER;
    v_now               TIMESTAMPTZ := now();
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: user not authenticated / غير مصرح: يرجى تسجيل الدخول'
            USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(u.is_platform_admin, false)
      INTO v_is_platform_admin
    FROM public.users AS u
    WHERE u.id = v_caller_id;

    IF NOT COALESCE(v_is_platform_admin, false) THEN
        RAISE EXCEPTION 'Permission denied: only platform admin can apply seat add-on orders / غير مصرح: هذه العملية متاحة لمدير المنصة فقط'
            USING ERRCODE = '42501';
    END IF;

    IF p_order_id IS NULL THEN
        RAISE EXCEPTION 'Order ID is required / معرف الطلب مطلوب'
            USING ERRCODE = '22023';
    END IF;

    -- Lock order row first
    SELECT
        o.id,
        o.tenant_id,
        o.order_kind,
        o.extra_seats,
        o.payment_status,
        o.expires_at,
        o.applied_at
      INTO v_order
    FROM public.subscription_orders AS o
    WHERE o.id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Seat add-on order not found / طلب المقاعد الإضافية غير موجود'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_order.order_kind IS DISTINCT FROM 'seat_addon' THEN
        RAISE EXCEPTION 'Order is not a seat add-on / هذا الطلب ليس طلب مقاعد إضافية'
            USING ERRCODE = '22023';
    END IF;

    IF v_order.tenant_id IS NULL THEN
        RAISE EXCEPTION 'Seat add-on order must be linked to a client workspace / يجب ربط طلب المقاعد الإضافية بشركة مسجلة'
            USING ERRCODE = '22023';
    END IF;

    IF COALESCE(v_order.extra_seats, 0) <= 0 THEN
        RAISE EXCEPTION 'Seat add-on order must specify at least 1 extra seat / يجب أن يحتوي الطلب على مقعد إضافي واحد على الأقل'
            USING ERRCODE = '22023';
    END IF;

    -- Lock tenant row to prevent concurrent read-modify-write races
    SELECT t.id, t.max_employees
      INTO v_tenant
    FROM public.tenants AS t
    WHERE t.id = v_order.tenant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target client workspace not found / مساحة عمل العميل غير موجودة'
            USING ERRCODE = 'P0002';
    END IF;

    -- Idempotent: if already applied, do NOT double-count seats
    IF v_order.applied_at IS NOT NULL THEN
        IF v_order.payment_status IS DISTINCT FROM 'paid' THEN
            UPDATE public.subscription_orders
            SET payment_status = 'paid'
            WHERE id = v_order.id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'already_applied', true,
            'order_id', v_order.id,
            'tenant_id', v_tenant.id,
            'max_employees', v_tenant.max_employees,
            'seats_added', 0,
            'applied_at', v_order.applied_at
        );
    END IF;

    -- Reject applying a seat add-on whose end date has already passed (Africa/Cairo calendar date)
    IF v_order.expires_at IS NOT NULL
       AND v_order.expires_at < (v_now AT TIME ZONE 'Africa/Cairo')::date
    THEN
        RAISE EXCEPTION 'Cannot apply an expired seat add-on (ended %). Update the end date or create a new add-on order. / لا يمكن تفعيل إضافة مقاعد منتهية الصلاحية (انتهت في %). يرجى تحديث تاريخ الانتهاء أو إنشاء طلب جديد.',
            v_order.expires_at, v_order.expires_at
            USING ERRCODE = '22023';
    END IF;

    -- Preserve NULL (unlimited); otherwise atomically increment max_employees
    IF v_tenant.max_employees IS NULL THEN
        v_new_max := NULL;
    ELSE
        v_new_max := v_tenant.max_employees + v_order.extra_seats;
        UPDATE public.tenants
        SET max_employees = v_new_max,
            updated_at = v_now
        WHERE id = v_tenant.id;
    END IF;

    UPDATE public.subscription_orders
    SET payment_status = 'paid',
        applied_at = v_now
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
        'success', true,
        'already_applied', false,
        'order_id', v_order.id,
        'tenant_id', v_tenant.id,
        'previous_max_employees', v_tenant.max_employees,
        'max_employees', v_new_max,
        'seats_added', v_order.extra_seats,
        'applied_at', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_seat_addon_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_seat_addon_order(UUID) TO authenticated;
