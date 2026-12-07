-- ==============================================================================
-- Migration: 20261207_rpc_and_tenant_creation_hardening.sql
-- Purpose:
--   1. Prevent cross-tenant takeover in admin_provision_employee, enforce seat
--      limits (tenants.max_employees), and require minimum 8-char passwords.
--   2. Close open INSERT policies on tenants and tenant_settings, require a
--      valid unused unexpired activation token inside create_tenant_and_bootstrap
--      (atomic claim in same transaction), and enforce p_user_id = auth.uid()
--      in claim_activation_token.
--   3. Harden auto_close_stale_attendance tenant/user authorization.
--   4. Pin search_path = public, pg_temp on all created/replaced SECURITY DEFINER
--      functions and on set_updated_at, sync_financial_adjustments_fields,
--      set_attendance_tenant_id (and other trigger helpers).
--   5. Tighten notifications INSERT policy to verify target user_id belongs to
--      the same tenant; preserve authenticated read access to global default
--      kpi_units (tenant_id IS NULL) + caller's tenant units.
--   6. Revoke EXECUTE from PUBLIC and anon on every SECURITY DEFINER function in
--      public, keeping anon only on validate_activation_token(text), and granting
--      authenticated only on RPCs called by the logged-in app and active RLS /
--      trigger-helper predicates.
--
-- IMPORTANT: Do NOT run directly against production without PR review.
-- Rollback SQL is provided in the PR description and commented at the bottom.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. admin_provision_employee: Strict caller tenant scope, anti-takeover,
--    seat-limit enforcement, and minimum password length 8.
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

    -- Enforce seat limit and password requirement when creating a new user
    IF v_is_creating THEN
        IF v_clean_password IS NULL THEN
            RAISE EXCEPTION 'Password is required (minimum 8 characters) / كلمة المرور مطلوبة (8 خانات على الأقل)'
                USING ERRCODE = '22023';
        END IF;

        SELECT t.max_employees INTO v_max_employees
        FROM public.tenants AS t
        WHERE t.id = v_target_tenant_id
        FOR UPDATE;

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

-- ------------------------------------------------------------------------------
-- 2. Close open tenant creation & harden onboarding RPCs
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Tenants: insert for authenticated users" ON public.tenants;
DROP POLICY IF EXISTS "Allow insert access to tenants for authenticated users" ON public.tenants;

DROP POLICY IF EXISTS "TenantSettings: insert for authenticated users" ON public.tenant_settings;
DROP POLICY IF EXISTS "Allow insert access to settings for authenticated users" ON public.tenant_settings;

-- Re-assert explicit WITH CHECK on tenant / tenant_settings UPDATE policies
DROP POLICY IF EXISTS "Tenants: super_admin can update own tenant" ON public.tenants;
CREATE POLICY "Tenants: super_admin can update own tenant" ON public.tenants
    FOR UPDATE
    TO authenticated
    USING (
        id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    )
    WITH CHECK (
        id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

DROP POLICY IF EXISTS "TenantSettings: super_admin can update" ON public.tenant_settings;
CREATE POLICY "TenantSettings: super_admin can update" ON public.tenant_settings
    FOR UPDATE
    TO authenticated
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    )
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

-- Re-create validate_activation_token with pinned search_path = public, pg_temp
CREATE OR REPLACE FUNCTION public.validate_activation_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_invitation RECORD;
BEGIN
    IF p_token IS NULL OR trim(p_token) = '' THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Missing activation token');
    END IF;

    SELECT id, company_name, email, role, is_used, expires_at
    INTO v_invitation
    FROM public.tenant_invitations
    WHERE token = trim(p_token);

    IF NOT FOUND THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Invalid activation link');
    END IF;

    IF v_invitation.is_used THEN
        RETURN jsonb_build_object('valid', false, 'error', 'This activation link has already been used');
    END IF;

    IF v_invitation.expires_at < now() THEN
        RETURN jsonb_build_object('valid', false, 'error', 'This activation link has expired');
    END IF;

    RETURN jsonb_build_object(
        'valid', true,
        'company_name', v_invitation.company_name,
        'email', v_invitation.email,
        'role', v_invitation.role::text
    );
END;
$$;

-- Harden claim_activation_token: must match auth.uid() and caller must not already belong to a tenant
CREATE OR REPLACE FUNCTION public.claim_activation_token(
    p_token        TEXT,
    p_user_id      UUID,
    p_company_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_auth_uid            UUID := auth.uid();
    v_existing_tid        UUID;
    v_is_platform_admin   BOOLEAN := false;
    v_invitation          RECORD;
    v_tenant_id           UUID;
    v_final_company_name  TEXT;
    v_user_email          TEXT;
    v_user_full_name      TEXT;
BEGIN
    IF v_auth_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: user must be signed in to claim an activation token / غير مصرح: يجب تسجيل الدخول أولاً'
            USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS NULL OR p_user_id IS DISTINCT FROM v_auth_uid THEN
        RAISE EXCEPTION 'Security violation: p_user_id must match the authenticated user / مخالفة أمنية: لا يمكن تفعيل رمز الدعوة لحساب آخر'
            USING ERRCODE = '42501';
    END IF;

    IF p_token IS NULL OR trim(p_token) = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Activation token is required');
    END IF;

    SELECT u.tenant_id, COALESCE(u.is_platform_admin, false), u.full_name
      INTO v_existing_tid, v_is_platform_admin, v_user_full_name
    FROM public.users AS u
    WHERE u.id = v_auth_uid;

    IF v_existing_tid IS NOT NULL THEN
        RAISE EXCEPTION 'User already belongs to a tenant / هذا الحساب مرتبط بشركة بالفعل'
            USING ERRCODE = '42501';
    END IF;

    IF v_is_platform_admin THEN
        RAISE EXCEPTION 'Platform admin accounts cannot claim tenant activation tokens / لا يمكن لحساب مالك المنصة تفعيل دعوة شركة'
            USING ERRCODE = '42501';
    END IF;

    -- Lock invitation row FOR UPDATE to prevent race conditions
    SELECT id, company_name, email, role, is_used, expires_at
    INTO v_invitation
    FROM public.tenant_invitations
    WHERE token = trim(p_token)
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid activation token');
    END IF;

    IF v_invitation.is_used THEN
        RETURN jsonb_build_object('success', false, 'error', 'Activation token already used');
    END IF;

    IF v_invitation.expires_at < now() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Activation token has expired');
    END IF;

    SELECT lower(au.email) INTO v_user_email
    FROM auth.users AS au
    WHERE au.id = v_auth_uid;

    -- Verify user matches invitation email if email was specified on the token
    IF v_invitation.email IS NOT NULL AND trim(v_invitation.email) <> '' THEN
        IF v_user_email IS NULL OR v_user_email <> lower(trim(v_invitation.email)) THEN
            RETURN jsonb_build_object('success', false, 'error', 'User email does not match invitation recipient');
        END IF;
    END IF;

    v_final_company_name := COALESCE(NULLIF(trim(p_company_name), ''), v_invitation.company_name);

    -- 1. Create the new Tenant
    INSERT INTO public.tenants (name, subscription_plan)
    VALUES (v_final_company_name, 'enterprise')
    RETURNING id INTO v_tenant_id;

    -- 2. Bind the caller to the new tenant and assign invitation role
    INSERT INTO public.users (id, email, full_name, role, tenant_id)
    VALUES (
        v_auth_uid,
        v_user_email,
        COALESCE(NULLIF(trim(v_user_full_name), ''), v_final_company_name || ' Admin'),
        v_invitation.role,
        v_tenant_id
    )
    ON CONFLICT (id) DO UPDATE
    SET
        tenant_id  = v_tenant_id,
        role       = v_invitation.role,
        email      = COALESCE(public.users.email, EXCLUDED.email),
        updated_at = now();

    -- 3. Mark invitation as consumed atomically
    UPDATE public.tenant_invitations
    SET
        is_used = true,
        used_by = v_auth_uid,
        used_at = now()
    WHERE id = v_invitation.id;

    -- Link corresponding subscription order if created from Platform Admin
    UPDATE public.subscription_orders
    SET tenant_id = v_tenant_id
    WHERE invitation_id = v_invitation.id
      AND tenant_id IS NULL;

    -- 4. Seed initial tenant_settings row (wizard subsequently uses UPDATE)
    INSERT INTO public.tenant_settings (
        tenant_id,
        industry,
        work_start_time,
        work_end_time,
        enable_advances,
        enable_commissions,
        enable_insurances,
        enable_shifts,
        enable_holiday_work_comp,
        enable_income_tax,
        enable_overtime,
        leave_approval_mode
    )
    VALUES (
        v_tenant_id,
        'Organization',
        '09:00',
        '17:00',
        true,
        true,
        true,
        true,
        true,
        false,
        true,
        'auto_approve'
    )
    ON CONFLICT (tenant_id) DO NOTHING;

    -- 5. Seed default shift & audit event
    INSERT INTO public.shifts (tenant_id, name, start_time, end_time)
    VALUES (v_tenant_id, 'Morning Shift', '09:00', '17:00');

    INSERT INTO public.system_audit_logs (tenant_id, actor_id, action_type, entity_name, entity_id, details)
    VALUES (
        v_tenant_id,
        v_auth_uid,
        'TENANT_CREATED',
        'tenants',
        v_tenant_id::TEXT,
        jsonb_build_object('company_name', v_final_company_name, 'invitation_id', v_invitation.id)
    );

    RETURN jsonb_build_object(
        'success', true,
        'tenant_id', v_tenant_id,
        'role', v_invitation.role::text,
        'company_name', v_final_company_name
    );
END;
$$;

-- Replace create_tenant_and_bootstrap: drop legacy unguarded 3-arg signature
-- and require a valid unused unexpired activation token consumed in the same tx.
DROP FUNCTION IF EXISTS public.create_tenant_and_bootstrap(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.create_tenant_and_bootstrap(TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.create_tenant_and_bootstrap(
    p_company_name TEXT,
    p_industry     TEXT DEFAULT 'Organization',
    p_full_name    TEXT DEFAULT NULL,
    p_token        TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id      UUID := auth.uid();
    v_existing_tid UUID;
    v_validation   JSONB;
    v_claim        JSONB;
    v_tenant_id    UUID;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: authentication required / غير مصرح: يرجى تسجيل الدخول'
            USING ERRCODE = '42501';
    END IF;

    SELECT u.tenant_id INTO v_existing_tid
    FROM public.users AS u
    WHERE u.id = v_user_id;

    IF v_existing_tid IS NOT NULL THEN
        RAISE EXCEPTION 'User already belongs to a tenant / هذا الحساب مرتبط بشركة بالفعل'
            USING ERRCODE = '42501';
    END IF;

    IF p_token IS NULL OR trim(p_token) = '' THEN
        RAISE EXCEPTION 'Activation token is required to create an organization / رمز التفعيل مطلوب لإنشاء شركة جديدة'
            USING ERRCODE = '42501';
    END IF;

    v_validation := public.validate_activation_token(p_token);
    IF NOT COALESCE((v_validation->>'valid')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_validation->>'error', 'Invalid activation token')
            USING ERRCODE = '42501';
    END IF;

    v_claim := public.claim_activation_token(p_token, v_user_id, p_company_name);
    IF NOT COALESCE((v_claim->>'success')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_claim->>'error', 'Failed to claim activation token')
            USING ERRCODE = '42501';
    END IF;

    v_tenant_id := (v_claim->>'tenant_id')::uuid;

    IF NULLIF(trim(COALESCE(p_industry, '')), '') IS NOT NULL THEN
        UPDATE public.tenant_settings
        SET industry = trim(p_industry),
            updated_at = now()
        WHERE tenant_id = v_tenant_id;
    END IF;

    IF NULLIF(trim(COALESCE(p_full_name, '')), '') IS NOT NULL THEN
        UPDATE public.users
        SET full_name = trim(p_full_name),
            updated_at = now()
        WHERE id = v_user_id;
    END IF;

    RETURN v_claim;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Harden RLS helper functions & auto_close_stale_attendance
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auth_tenant_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT tenant_id FROM public.users WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.auth_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT role::TEXT FROM public.users WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.auto_close_stale_attendance(
    p_user_id   UUID DEFAULT NULL,
    p_tenant_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count           INTEGER := 0;
    v_cairo_now       TIMESTAMPTZ;
    v_caller_uid      UUID := auth.uid();
    v_caller_role     TEXT;
    v_caller_tenant   UUID;
    v_target_user_id  UUID := p_user_id;
    v_target_tenant   UUID := p_tenant_id;
BEGIN
    -- NOTE: current_user is always the function owner (postgres) inside SECURITY DEFINER,
    -- so gate on the JWT instead. anon has no EXECUTE; service_role / cron calls carry no auth.uid().
    IF v_caller_uid IS NOT NULL THEN

        SELECT u.role::text, u.tenant_id
          INTO v_caller_role, v_caller_tenant
        FROM public.users AS u
        WHERE u.id = v_caller_uid;

        IF v_caller_tenant IS NULL THEN
            RETURN 0;
        END IF;

        IF p_tenant_id IS NOT NULL AND p_tenant_id IS DISTINCT FROM v_caller_tenant THEN
            RAISE EXCEPTION 'Security violation: cross-tenant attendance operation denied'
                USING ERRCODE = '42501';
        END IF;

        IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_caller_uid THEN
            IF v_caller_role NOT IN ('manager', 'super_admin') THEN
                RAISE EXCEPTION 'Security violation: cannot close another employee attendance session'
                    USING ERRCODE = '42501';
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM public.users AS tu
                WHERE tu.id = p_user_id AND tu.tenant_id = v_caller_tenant
            ) THEN
                RAISE EXCEPTION 'Security violation: target employee does not belong to your company'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        v_target_tenant := v_caller_tenant;
        IF v_target_user_id IS NULL AND v_caller_role NOT IN ('manager', 'super_admin') THEN
            v_target_user_id := v_caller_uid;
        END IF;
    END IF;

    v_cairo_now := CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Cairo';

    WITH stale_records AS (
        SELECT
            a.id,
            a.date,
            a.check_in_time,
            CASE
                WHEN s.end_time IS NOT NULL AND s.start_time IS NOT NULL THEN
                    CASE
                        WHEN s.end_time::time < s.start_time::time THEN
                            (a.check_in_time::date + interval '1 day' + s.end_time::time)
                        ELSE
                            (a.check_in_time::date + s.end_time::time)
                    END
                WHEN ts.work_end_time IS NOT NULL
                     AND (a.check_in_time::date + ts.work_end_time::time) > a.check_in_time THEN
                    (a.check_in_time::date + ts.work_end_time::time)
                ELSE
                    a.check_in_time + (COALESCE(u.required_daily_hours, 8) || ' hours')::interval
            END AS resolved_check_out
        FROM public.attendance a
        LEFT JOIN public.users u ON u.id = a.user_id
        LEFT JOIN public.shifts s ON s.id = u.shift_id
        LEFT JOIN public.tenant_settings ts ON ts.tenant_id = a.tenant_id
        WHERE a.check_out_time IS NULL
          AND (
              (a.date < v_cairo_now::date AND a.check_in_time < NOW() - interval '14 hours')
              OR a.check_in_time < NOW() - interval '20 hours'
          )
          AND (v_target_user_id IS NULL OR a.user_id = v_target_user_id)
          AND (v_target_tenant IS NULL OR a.tenant_id = v_target_tenant)
    ),
    updated AS (
        UPDATE public.attendance a
        SET
            check_out_time      = sr.resolved_check_out,
            is_missing_checkout = true,
            check_out_note      = 'إغلاق تلقائي: نسيت تسجيل الإنصراف (Auto-closed: forgotten check-out)',
            overtime_minutes    = 0
        FROM stale_records sr
        WHERE a.id = sr.id
        RETURNING a.id
    )
    SELECT count(*) INTO v_count FROM updated;

    RETURN v_count;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. Pin mutable search_path on trigger functions
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_financial_adjustments_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.date IS NOT NULL AND NEW.month IS NULL THEN
        NEW.month := NEW.date;
    ELSIF NEW.month IS NOT NULL AND NEW.date IS NULL THEN
        NEW.date := NEW.month;
    END IF;

    IF NEW.notes IS NOT NULL AND NEW.description IS NULL THEN
        NEW.description := NEW.notes;
    ELSIF NEW.description IS NOT NULL AND NEW.notes IS NULL THEN
        NEW.notes := NEW.description;
    END IF;

    RETURN NEW;
END;
$$;

-- Guarded pinning for set_attendance_tenant_id (live-only trigger) and other trigger helpers
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS func
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
              'set_attendance_tenant_id',
              'set_department_tenant_id',
              'set_kpi_unit_tenant_id',
              'set_employee_target_tenant_id',
              'set_kpi_entry_tenant_id',
              'handle_new_user'
          )
    LOOP
        EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', r.func);
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 5. Notifications INSERT policy & kpi_units SELECT policy
-- ------------------------------------------------------------------------------
-- SECURITY DEFINER boolean helper so employees (who cannot SELECT coworkers'
-- public.users rows) can still notify their manager / super_admin in the same
-- tenant while blocking cross-tenant notification injection.
CREATE OR REPLACE FUNCTION public.user_belongs_to_tenant(
    p_user_id   UUID,
    p_tenant_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.users AS u
        WHERE u.id = p_user_id
          AND p_tenant_id IS NOT NULL
          AND u.tenant_id = p_tenant_id
          AND public.auth_tenant_id() = p_tenant_id
    );
$$;

DROP POLICY IF EXISTS "Notif: insert by same tenant" ON public.notifications;
CREATE POLICY "Notif: insert by same tenant" ON public.notifications
    FOR INSERT
    TO authenticated
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND public.user_belongs_to_tenant(user_id, tenant_id)
    );

-- kpi_units: tenant_id IS NULL rows are global system defaults (calls, pieces,
-- reports, tasks) shared across all authenticated organizations by design
-- (see EmployeeManagement.tsx delete guard and 20261011_storage_kpi_units_fix.sql).
-- Scope SELECT explicitly TO authenticated so anon has no read access.
DROP POLICY IF EXISTS "Allow read access to KPI units" ON public.kpi_units;
CREATE POLICY "Allow read access to KPI units" ON public.kpi_units
    FOR SELECT
    TO authenticated
    USING (
        tenant_id IS NULL
        OR tenant_id = (SELECT public.auth_tenant_id())
    );

-- ------------------------------------------------------------------------------
-- 5b. kpi_units: move tenant-specific units out of the global (tenant_id IS NULL) set
-- ------------------------------------------------------------------------------
-- 'meeting', 'زيارة دكتور' and 'مراكز طبية' were created by Ashmawy Org staff (before and
-- right after that tenant was set up; every kpi_entries row that uses them belongs to an
-- Ashmawy Org user, and no other company references them). Only calls / pieces / tasks stay global.
-- Keyed by unit id AND tenant_id IS NULL, so re-running is a no-op; skipped if the owner
-- tenant already has a unit with the same name.
UPDATE public.kpi_units AS k
SET tenant_id = 'ee8bd58c-26c6-4c36-a6dc-70672ad249b1'::uuid
WHERE k.tenant_id IS NULL
  AND k.id IN (
      '3468a7e3-f1b2-45eb-bebb-6c4f3ce29160'::uuid,  -- meeting
      'e59bdd4a-482e-4d93-a040-04c886f73b5e'::uuid,  -- زيارة دكتور
      'dd5e2b4f-e49f-4f42-90a8-a8101f8027c5'::uuid   -- مراكز طبية
  )
  AND EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = 'ee8bd58c-26c6-4c36-a6dc-70672ad249b1'::uuid)
  AND NOT EXISTS (
      SELECT 1 FROM public.kpi_units o
      WHERE o.tenant_id = 'ee8bd58c-26c6-4c36-a6dc-70672ad249b1'::uuid
        AND lower(o.name) = lower(k.name)
  );

-- ------------------------------------------------------------------------------
-- 6. Revoke anon / PUBLIC EXECUTE on EVERY SECURITY DEFINER function in public;
--    grant authenticated ONLY to app RPCs and active RLS / trigger predicates;
--    keep anon ONLY on validate_activation_token(text); leave triggers ungranted.
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    r RECORD;
    v_sig TEXT;
    v_args TEXT;
    v_used_in_policy_or_default BOOLEAN;
BEGIN
    FOR r IN
        SELECT
            p.oid,
            p.proname,
            p.prorettype,
            p.oid::regprocedure AS regproc
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef = true
    LOOP
        v_sig := r.regproc::text;
        v_args := pg_get_function_identity_arguments(r.oid);

        -- Step A: Revoke everything from PUBLIC, anon, authenticated
        EXECUTE format(
            'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
            v_sig
        );

        -- Step B: Trigger functions do not need EXECUTE grants
        IF r.prorettype = 'trigger'::regtype THEN
            CONTINUE;
        END IF;

        -- Step C: Non-trigger functions retain service_role
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);

        -- Step D: Pre-login onboarding token check only -> anon + authenticated
        IF r.proname = 'validate_activation_token' AND v_args = 'p_token text' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', v_sig);
            CONTINUE;
        END IF;

        -- Step E: Logged-in app .rpc() functions -> authenticated
        IF r.proname IN (
            'get_my_profile',
            'claim_activation_token',
            'create_tenant_and_bootstrap',
            'admin_provision_employee',
            'list_tenant_directory'
        ) OR (
            r.proname = 'auto_close_stale_attendance'
            AND v_args = 'p_user_id uuid, p_tenant_id uuid'
        ) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
            CONTINUE;
        END IF;

        -- Step F: Active RLS / column-default / INVOKER-trigger helper predicates
        -- required by authenticated table queries
        IF r.proname IN (
            'auth_tenant_id',
            'auth_user_role',
            'is_current_platform_admin',
            'shift_swap_target_in_requester_tenant',
            'user_belongs_to_tenant'
        ) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
            CONTINUE;
        END IF;

        -- Step G: Legacy RLS helpers (only keep authenticated if still referenced
        -- by an active pg_policy or column default in pg_depend)
        IF r.proname IN (
            'get_current_user_role',
            'get_current_tenant_id',
            'get_current_by_role_manager_or_admin',
            'tenant_policy_check'
        ) THEN
            SELECT EXISTS (
                SELECT 1
                FROM pg_depend AS d
                WHERE d.refclassid = 'pg_proc'::regclass
                  AND d.refobjid = r.oid
                  AND d.classid IN ('pg_policy'::regclass, 'pg_attrdef'::regclass)
            ) INTO v_used_in_policy_or_default;

            IF v_used_in_policy_or_default THEN
                EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
            END IF;
        END IF;
    END LOOP;

    -- Also revoke PUBLIC/anon/authenticated on INVOKER trigger functions touched
    FOR r IN
        SELECT p.oid::regprocedure AS regproc
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
              'set_updated_at',
              'sync_financial_adjustments_fields',
              'set_attendance_tenant_id'
          )
    LOOP
        EXECUTE format(
            'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
            r.regproc
        );
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- ==============================================================================
-- ROLLBACK: use supabase/rollback/20261207_rpc_and_tenant_creation_hardening.rollback.sql
-- (exact pre-PR3 function bodies, ACLs and policies). The summary below is informational only and
-- must NOT be used to re-grant EXECUTE on every definer function (that re-opens the PR #2 salary RPCs).
--
-- 1. Re-open tenant / tenant_settings INSERT policies (not recommended):
--    CREATE POLICY "Tenants: insert for authenticated users" ON public.tenants
--      FOR INSERT WITH CHECK (auth.role() = 'authenticated');
--    CREATE POLICY "TenantSettings: insert for authenticated users" ON public.tenant_settings
--      FOR INSERT WITH CHECK (auth.role() = 'authenticated');
-- 2. Restore prior notifications INSERT policy:
--    DROP POLICY IF EXISTS "Notif: insert by same tenant" ON public.notifications;
--    CREATE POLICY "Notif: insert by same tenant" ON public.notifications
--      FOR INSERT WITH CHECK (tenant_id = public.auth_tenant_id());
--    DROP FUNCTION IF EXISTS public.user_belongs_to_tenant(uuid, uuid);
-- 3. Restore prior 3-arg create_tenant_and_bootstrap from 20260823_humai_core_fix.sql,
--    prior claim_activation_token from 20260920_secure_onboarding_and_role_guards.sql,
--    prior admin_provision_employee from 20261031_auto_confirm_and_provision_fix.sql,
--    and prior auto_close_stale_attendance from 20261007_stale_attendance_auto_close.sql.
-- ==============================================================================
