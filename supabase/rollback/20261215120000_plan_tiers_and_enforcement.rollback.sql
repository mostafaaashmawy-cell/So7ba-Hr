-- ==============================================================================
-- Rollback: 20261215120000_plan_tiers_and_enforcement.rollback.sql
-- Reverts runtime enforcement & RPCs added by 20261215120000_plan_tiers_and_enforcement.sql.
-- Note: Additive nullable columns (`plan_tier`, `order_kind`, `parent_order_id`,
--       `extra_seats`, `extra_seat_unit_price`) are intentionally NOT dropped
--       so no business/order data is lost on rollback.
-- ==============================================================================

-- 1. Drop seat-limit defence-in-depth trigger & helpers
DROP TRIGGER IF EXISTS trg_enforce_tenant_seat_limit ON public.users;
DROP FUNCTION IF EXISTS public.enforce_tenant_seat_limit();
DROP FUNCTION IF EXISTS public._tenant_seat_capacity_exceeded(UUID, UUID);

-- 2. Drop tenant_seat_status & apply_seat_addon_order RPCs
DROP FUNCTION IF EXISTS public.tenant_seat_status();
DROP FUNCTION IF EXISTS public.apply_seat_addon_order(UUID);

-- 3. Drop optional partial indexes added for seat add-ons
DROP INDEX IF EXISTS public.idx_subscription_orders_seat_addon_expiry;
DROP INDEX IF EXISTS public.idx_subscription_orders_parent_order_id;

-- 4. Restore guard_tenant_privileged_columns to pre-PR-C locked column list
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

-- 5. Restore admin_provision_employee to pre-PR-C (20261207_rpc_and_tenant_creation_hardening.sql)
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

            v_target_user_id := v_email_owner_id;
            v_is_creating := false;
            v_exists_in_auth := true;
        ELSE
            v_target_user_id := gen_random_uuid();
            v_is_creating := true;
            v_exists_in_auth := false;
        END IF;
    END IF;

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
            instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
            confirmation_token, recovery_token, email_change_token_new, email_change,
            email_change_token_current, phone_change, phone_change_token, reauthentication_token,
            raw_app_meta_data, raw_user_meta_data, created_at, updated_at
        )
        VALUES (
            '00000000-0000-0000-0000-000000000000', v_target_user_id, 'authenticated', 'authenticated',
            v_clean_email, v_enc_pass, now(), '', '', '', '', '', '', '', '',
            '{"provider": "email", "providers": ["email"]}'::jsonb,
            jsonb_build_object('full_name', p_full_name, 'role', v_clean_role), now(), now()
        );

        INSERT INTO auth.identities (
            id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
        )
        VALUES (
            gen_random_uuid(), v_target_user_id::text, v_target_user_id,
            jsonb_build_object('sub', v_target_user_id::text, 'email', v_clean_email, 'full_name', p_full_name),
            'email', now(), now(), now()
        );
    END IF;

    INSERT INTO public.users (
        id, tenant_id, email, full_name, full_name_ar, full_name_en, role, mobile,
        national_id, id_number, id_expiry_date, birth_date, age, address, qualification,
        emergency_contact_phone, emergency_contact_relation, military_status, job_title,
        department_id, manager_id, hire_date, contract_type, probation_period,
        probation_end_date, contract_end_date, annual_leave_allowance, shift_id,
        is_remote, is_flexible, required_daily_hours, kpi_unit, basic_salary,
        commission_rate, income_tax_rate, social_insurance, health_insurance,
        insurance_number, payout_method, bank_name, bank_account_number, iban,
        wallet_phone_number, instapay_handle, fawry_mobile_number,
        national_id_front_url, national_id_back_url, criminal_record_url,
        graduation_cert_url, military_cert_url, insurance_print_url, created_at, updated_at
    )
    VALUES (
        v_target_user_id, v_target_tenant_id, v_clean_email, p_full_name,
        NULLIF(p_profile_data->>'full_name_ar', ''), NULLIF(p_profile_data->>'full_name_en', ''),
        v_clean_role::user_role, NULLIF(p_profile_data->>'mobile', ''),
        NULLIF(p_profile_data->>'national_id', ''),
        NULLIF(COALESCE(p_profile_data->>'id_number', p_profile_data->>'national_id'), ''),
        NULLIF(p_profile_data->>'id_expiry_date', '')::date, NULLIF(p_profile_data->>'birth_date', '')::date,
        NULLIF(p_profile_data->>'age', '')::integer, NULLIF(p_profile_data->>'address', ''),
        NULLIF(p_profile_data->>'qualification', ''), NULLIF(p_profile_data->>'emergency_contact_phone', ''),
        NULLIF(p_profile_data->>'emergency_contact_relation', ''),
        COALESCE(NULLIF(p_profile_data->>'military_status', ''), 'not_applicable'),
        NULLIF(p_profile_data->>'job_title', ''), v_dept_id, v_mgr_id,
        NULLIF(p_profile_data->>'hire_date', '')::date,
        COALESCE(NULLIF(p_profile_data->>'contract_type', ''), 'Full-Time'),
        COALESCE((p_profile_data->>'probation_period')::integer, 3),
        NULLIF(p_profile_data->>'probation_end_date', '')::date,
        NULLIF(p_profile_data->>'contract_end_date', '')::date,
        COALESCE((p_profile_data->>'annual_leave_allowance')::integer, 21),
        v_shift_id, COALESCE((p_profile_data->>'is_remote')::boolean, false),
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
        NULLIF(p_profile_data->>'bank_name', ''), NULLIF(p_profile_data->>'bank_account_number', ''),
        NULLIF(p_profile_data->>'iban', ''), NULLIF(p_profile_data->>'wallet_phone_number', ''),
        NULLIF(p_profile_data->>'instapay_handle', ''), NULLIF(p_profile_data->>'fawry_mobile_number', ''),
        NULLIF(p_profile_data->>'national_id_front_url', ''), NULLIF(p_profile_data->>'national_id_back_url', ''),
        NULLIF(p_profile_data->>'criminal_record_url', ''), NULLIF(p_profile_data->>'graduation_cert_url', ''),
        NULLIF(p_profile_data->>'military_cert_url', ''), NULLIF(p_profile_data->>'insurance_print_url', ''),
        now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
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
