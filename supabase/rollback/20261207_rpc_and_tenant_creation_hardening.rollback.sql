-- PR3 ROLLBACK generated from live snapshot taken 2026-12-07 ~17:20 Cairo, BEFORE applying PR3.
-- NOT a migration (lives outside supabase/migrations). Run manually in the SQL editor only if PR #3 must be reverted.
-- Restores policies, the 9 replaced function bodies, and the exact pre-PR3 EXECUTE ACLs (does NOT reopen PR2-locked salary RPCs).
BEGIN;
DROP POLICY IF EXISTS "Tenants: insert for authenticated users" ON public.tenants;
CREATE POLICY "Tenants: insert for authenticated users" ON public.tenants FOR INSERT WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "TenantSettings: insert for authenticated users" ON public.tenant_settings;
CREATE POLICY "TenantSettings: insert for authenticated users" ON public.tenant_settings FOR INSERT WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Tenants: super_admin can update own tenant" ON public.tenants;
CREATE POLICY "Tenants: super_admin can update own tenant" ON public.tenants FOR UPDATE USING ((id = auth_tenant_id()) AND (auth_user_role() = 'super_admin'::text));
DROP POLICY IF EXISTS "TenantSettings: super_admin can update" ON public.tenant_settings;
CREATE POLICY "TenantSettings: super_admin can update" ON public.tenant_settings FOR UPDATE USING ((tenant_id = auth_tenant_id()) AND (auth_user_role() = 'super_admin'::text));
DROP POLICY IF EXISTS "Notif: insert by same tenant" ON public.notifications;
CREATE POLICY "Notif: insert by same tenant" ON public.notifications FOR INSERT WITH CHECK (tenant_id = auth_tenant_id());
DROP FUNCTION IF EXISTS public.user_belongs_to_tenant(uuid, uuid);
DROP POLICY IF EXISTS "Allow read access to KPI units" ON public.kpi_units;
CREATE POLICY "Allow read access to KPI units" ON public.kpi_units FOR SELECT USING ((tenant_id IS NULL) OR (tenant_id = auth_tenant_id()));
DROP FUNCTION IF EXISTS public.create_tenant_and_bootstrap(text, text, text, text);
-- live function bodies (pre-PR3)
CREATE OR REPLACE FUNCTION public.admin_provision_employee(p_email text, p_password text, p_full_name text, p_role text DEFAULT 'employee'::text, p_user_id uuid DEFAULT NULL::uuid, p_profile_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_tenant_id UUID;
    v_caller_is_platform_admin BOOLEAN;
    v_target_user_id UUID;
    v_target_tenant_id UUID;
    v_enc_pass TEXT;
    v_clean_email TEXT;
    v_exists_in_auth BOOLEAN;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: User not authenticated');
    END IF;

    SELECT role::text, tenant_id, is_platform_admin INTO v_caller_role, v_caller_tenant_id, v_caller_is_platform_admin
    FROM public.users
    WHERE id = v_caller_id;

    IF v_caller_role NOT IN ('super_admin') AND NOT COALESCE(v_caller_is_platform_admin, false) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Permission denied: Super Admin role required');
    END IF;

    v_clean_email := lower(trim(p_email));
    IF v_clean_email IS NULL OR v_clean_email = '' OR position('@' in v_clean_email) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Valid email address is required for employee login credentials');
    END IF;

    IF p_password IS NOT NULL AND length(trim(p_password)) < 6 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Password must be at least 6 characters long');
    END IF;

    -- Determine target user and target tenant
    v_target_user_id := p_user_id;

    IF v_target_user_id IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = v_target_user_id) INTO v_exists_in_auth;
        SELECT COALESCE(NULLIF(p_profile_data->>'tenant_id', '')::uuid, v_caller_tenant_id, tenant_id)
        INTO v_target_tenant_id
        FROM public.users WHERE id = v_target_user_id;
    ELSE
        SELECT id INTO v_target_user_id FROM auth.users WHERE lower(email) = v_clean_email;
        v_exists_in_auth := (v_target_user_id IS NOT NULL);
        v_target_tenant_id := COALESCE(NULLIF(p_profile_data->>'tenant_id', '')::uuid, v_caller_tenant_id);
    END IF;

    IF v_exists_in_auth THEN
        -- Check if new email is used by another user
        IF EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = v_clean_email AND id <> v_target_user_id) THEN
            RETURN jsonb_build_object('success', false, 'error', 'This email is already in use by another account');
        END IF;

        -- UPDATE existing user credentials in auth.users
        IF p_password IS NOT NULL AND trim(p_password) <> '' THEN
            v_enc_pass := extensions.crypt(trim(p_password), extensions.gen_salt('bf', 10));
            UPDATE auth.users
            SET encrypted_password = v_enc_pass,
                email = v_clean_email,
                raw_user_meta_data = jsonb_build_object('full_name', p_full_name, 'role', p_role),
                updated_at = now()
            WHERE id = v_target_user_id;
        ELSE
            UPDATE auth.users
            SET email = v_clean_email,
                raw_user_meta_data = jsonb_build_object('full_name', p_full_name, 'role', p_role),
                updated_at = now()
            WHERE id = v_target_user_id;
        END IF;

        -- UPDATE or INSERT into auth.identities
        IF EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_target_user_id) THEN
            UPDATE auth.identities
            SET identity_data = jsonb_build_object('sub', v_target_user_id::text, 'email', v_clean_email, 'full_name', p_full_name),
                updated_at = now()
            WHERE user_id = v_target_user_id;
        ELSE
            INSERT INTO auth.identities (
                id,
                provider_id,
                user_id,
                identity_data,
                provider,
                last_sign_in_at,
                created_at,
                updated_at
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
        -- CREATE new user in auth.users
        IF p_password IS NULL OR trim(p_password) = '' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Password is required to create new login credentials');
        END IF;

        IF EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = v_clean_email) THEN
            RETURN jsonb_build_object('success', false, 'error', 'An account with this email already exists');
        END IF;

        v_target_user_id := COALESCE(p_user_id, gen_random_uuid());
        v_enc_pass := extensions.crypt(trim(p_password), extensions.gen_salt('bf', 10));

        -- NOTE: confirmed_at is ALWAYS GENERATED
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
            jsonb_build_object('full_name', p_full_name, 'role', p_role),
            now(),
            now()
        );

        INSERT INTO auth.identities (
            id,
            provider_id,
            user_id,
            identity_data,
            provider,
            last_sign_in_at,
            created_at,
            updated_at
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

    -- Upsert profile into public.users
    INSERT INTO public.users (
        id,
        tenant_id,
        full_name,
        full_name_ar,
        email,
        role,
        mobile,
        national_id,
        job_title,
        department_id,
        manager_id,
        basic_salary,
        shift_id,
        contract_type,
        probation_period,
        hire_date,
        annual_leave_allowance,
        payout_method,
        bank_name,
        bank_account_number,
        iban,
        wallet_phone_number,
        instapay_handle,
        fawry_mobile_number,
        is_remote,
        is_flexible,
        required_daily_hours,
        commission_rate,
        income_tax_rate,
        social_insurance,
        health_insurance,
        insurance_number,
        address,
        qualification,
        age,
        birth_date,
        id_expiry_date,
        emergency_contact_phone,
        emergency_contact_relation,
        military_status,
        updated_at
    )
    VALUES (
        v_target_user_id,
        v_target_tenant_id,
        p_full_name,
        p_profile_data->>'full_name_ar',
        v_clean_email,
        p_role::user_role,
        p_profile_data->>'mobile',
        p_profile_data->>'national_id',
        p_profile_data->>'job_title',
        NULLIF(p_profile_data->>'department_id', '')::uuid,
        NULLIF(p_profile_data->>'manager_id', '')::uuid,
        COALESCE((p_profile_data->>'basic_salary')::numeric, 0),
        NULLIF(p_profile_data->>'shift_id', '')::uuid,
        COALESCE(p_profile_data->>'contract_type', 'Full-Time'),
        COALESCE((p_profile_data->>'probation_period')::integer, 3),
        NULLIF(p_profile_data->>'hire_date', '')::date,
        COALESCE((p_profile_data->>'annual_leave_allowance')::integer, 21),
        COALESCE(p_profile_data->>'payout_method', 'cash'),
        p_profile_data->>'bank_name',
        p_profile_data->>'bank_account_number',
        p_profile_data->>'iban',
        p_profile_data->>'wallet_phone_number',
        p_profile_data->>'instapay_handle',
        p_profile_data->>'fawry_mobile_number',
        COALESCE((p_profile_data->>'is_remote')::boolean, false),
        COALESCE((p_profile_data->>'is_flexible')::boolean, false),
        COALESCE((p_profile_data->>'required_daily_hours')::numeric, 8),
        COALESCE((p_profile_data->>'commission_rate')::numeric, 0),
        COALESCE((p_profile_data->>'income_tax_rate')::numeric, 0),
        COALESCE((p_profile_data->>'social_insurance')::numeric, 0),
        COALESCE((p_profile_data->>'health_insurance')::numeric, 0),
        p_profile_data->>'insurance_number',
        p_profile_data->>'address',
        p_profile_data->>'qualification',
        NULLIF(p_profile_data->>'age', '')::integer,
        NULLIF(p_profile_data->>'birth_date', '')::date,
        NULLIF(p_profile_data->>'id_expiry_date', '')::date,
        p_profile_data->>'emergency_contact_phone',
        p_profile_data->>'emergency_contact_relation',
        COALESCE(p_profile_data->>'military_status', 'not_applicable'),
        now()
    )
    ON CONFLICT (id) DO UPDATE SET
        tenant_id = COALESCE(EXCLUDED.tenant_id, public.users.tenant_id),
        full_name = EXCLUDED.full_name,
        full_name_ar = COALESCE(EXCLUDED.full_name_ar, public.users.full_name_ar),
        email = EXCLUDED.email,
        role = EXCLUDED.role,
        mobile = EXCLUDED.mobile,
        national_id = EXCLUDED.national_id,
        job_title = EXCLUDED.job_title,
        department_id = EXCLUDED.department_id,
        manager_id = EXCLUDED.manager_id,
        basic_salary = EXCLUDED.basic_salary,
        shift_id = EXCLUDED.shift_id,
        contract_type = EXCLUDED.contract_type,
        probation_period = EXCLUDED.probation_period,
        hire_date = EXCLUDED.hire_date,
        annual_leave_allowance = EXCLUDED.annual_leave_allowance,
        payout_method = EXCLUDED.payout_method,
        bank_name = EXCLUDED.bank_name,
        bank_account_number = EXCLUDED.bank_account_number,
        iban = EXCLUDED.iban,
        wallet_phone_number = EXCLUDED.wallet_phone_number,
        instapay_handle = EXCLUDED.instapay_handle,
        fawry_mobile_number = EXCLUDED.fawry_mobile_number,
        is_remote = EXCLUDED.is_remote,
        is_flexible = EXCLUDED.is_flexible,
        required_daily_hours = EXCLUDED.required_daily_hours,
        commission_rate = EXCLUDED.commission_rate,
        income_tax_rate = EXCLUDED.income_tax_rate,
        social_insurance = EXCLUDED.social_insurance,
        health_insurance = EXCLUDED.health_insurance,
        insurance_number = EXCLUDED.insurance_number,
        address = EXCLUDED.address,
        qualification = EXCLUDED.qualification,
        age = EXCLUDED.age,
        birth_date = EXCLUDED.birth_date,
        id_expiry_date = EXCLUDED.id_expiry_date,
        emergency_contact_phone = EXCLUDED.emergency_contact_phone,
        emergency_contact_relation = EXCLUDED.emergency_contact_relation,
        military_status = EXCLUDED.military_status,
        updated_at = now();

    RETURN jsonb_build_object(
        'success', true,
        'user_id', v_target_user_id,
        'email', v_clean_email
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.claim_activation_token(p_token text, p_user_id uuid, p_company_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_invitation RECORD;
    v_tenant_id UUID;
    v_final_company_name TEXT;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'User ID required');
    END IF;

    -- Lock invitation row for update to prevent race conditions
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

    -- Verify user matches invitation email if email was specified
    IF v_invitation.email IS NOT NULL AND v_invitation.email <> '' THEN
        IF NOT EXISTS (
            SELECT 1 FROM auth.users 
            WHERE id = p_user_id AND lower(email) = lower(v_invitation.email)
        ) THEN
            RETURN jsonb_build_object('success', false, 'error', 'User email does not match invitation recipient');
        END IF;
    END IF;

    v_final_company_name := COALESCE(nullif(trim(p_company_name), ''), v_invitation.company_name);

    -- 1. Create the new Tenant
    INSERT INTO public.tenants (name, subscription_plan)
    VALUES (v_final_company_name, 'enterprise')
    RETURNING id INTO v_tenant_id;

    -- 2. Bind the user to the tenant and assign role
    INSERT INTO public.users (id, full_name, role, tenant_id)
    VALUES (
        p_user_id,
        v_final_company_name || ' Admin',
        v_invitation.role,
        v_tenant_id
    )
    ON CONFLICT (id) DO UPDATE
    SET 
        tenant_id = v_tenant_id,
        role = v_invitation.role,
        updated_at = now();

    -- 3. Mark invitation as used
    UPDATE public.tenant_invitations
    SET 
        is_used = true,
        used_by = p_user_id,
        used_at = now()
    WHERE id = v_invitation.id;

    -- 4. Seed initial tenant_settings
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

    RETURN jsonb_build_object(
        'success', true,
        'tenant_id', v_tenant_id,
        'role', v_invitation.role::text,
        'company_name', v_final_company_name
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_tenant_and_bootstrap(p_company_name text, p_industry text DEFAULT 'Organization'::text, p_full_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_user_id      UUID := auth.uid();
    v_tenant_id    UUID;
    v_existing_tid UUID;
BEGIN
    SELECT tenant_id INTO v_existing_tid FROM public.users WHERE id = v_user_id;
    IF v_existing_tid IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'User already belongs to a tenant.', 'tenant_id', v_existing_tid);
    END IF;

    INSERT INTO public.tenants (name) VALUES (p_company_name) RETURNING id INTO v_tenant_id;
    INSERT INTO public.tenant_settings (tenant_id, industry) VALUES (v_tenant_id, p_industry);

    UPDATE public.users
    SET tenant_id = v_tenant_id, role = 'super_admin',
        full_name = COALESCE(p_full_name, full_name)
    WHERE id = v_user_id;

    INSERT INTO public.shifts (tenant_id, name, start_time, end_time)
    VALUES (v_tenant_id, 'Morning Shift', '08:00', '16:00');

    INSERT INTO public.system_audit_logs (tenant_id, actor_id, action_type, entity_name, entity_id, details)
    VALUES (v_tenant_id, v_user_id, 'TENANT_CREATED', 'tenants', v_tenant_id::TEXT,
            jsonb_build_object('company_name', p_company_name, 'industry', p_industry));

    RETURN jsonb_build_object('success', true, 'tenant_id', v_tenant_id);

EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.validate_activation_token(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
CREATE OR REPLACE FUNCTION public.auth_tenant_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT tenant_id FROM public.users WHERE id = auth.uid();
$function$;
CREATE OR REPLACE FUNCTION public.auth_user_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT role::TEXT FROM public.users WHERE id = auth.uid();
$function$;
CREATE OR REPLACE FUNCTION public.auto_close_stale_attendance(p_user_id uuid DEFAULT NULL::uuid, p_tenant_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer := 0;
  v_cairo_now timestamptz;
BEGIN
  v_cairo_now := CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Cairo';

  WITH stale_records AS (
    SELECT 
      a.id,
      a.date,
      a.check_in_time,
      CASE 
        -- 1. If assigned shift exists with start and end time:
        WHEN s.end_time IS NOT NULL AND s.start_time IS NOT NULL THEN
          CASE 
            -- Overnight shift (end_time < start_time): ends next day
            WHEN s.end_time::time < s.start_time::time THEN
              (a.check_in_time::date + interval '1 day' + s.end_time::time)
            ELSE
              (a.check_in_time::date + s.end_time::time)
          END
        -- 2. If daytime work_end_time exists AND it is after check_in_time on that day:
        WHEN ts.work_end_time IS NOT NULL AND (a.check_in_time::date + ts.work_end_time::time) > a.check_in_time THEN
          (a.check_in_time::date + ts.work_end_time::time)
        -- 3. Flexible / Remote / Custom hours (e.g. 6 hours daily, or 8 hours fallback):
        ELSE 
          a.check_in_time + (COALESCE(u.required_daily_hours, 8) || ' hours')::interval
      END AS resolved_check_out
    FROM public.attendance a
    LEFT JOIN public.users u ON u.id = a.user_id
    LEFT JOIN public.shifts s ON s.id = u.shift_id
    LEFT JOIN public.tenant_settings ts ON ts.tenant_id = a.tenant_id
    WHERE a.check_out_time IS NULL
      AND (
        -- Stale if checked in on a prior date AND at least 14 hours have elapsed
        (a.date < v_cairo_now::date AND a.check_in_time < NOW() - interval '14 hours')
        -- OR unconditionally stale if older than 20 hours
        OR a.check_in_time < NOW() - interval '20 hours'
      )
      AND (p_user_id IS NULL OR a.user_id = p_user_id)
      AND (p_tenant_id IS NULL OR a.tenant_id = p_tenant_id)
  ),
  updated AS (
    UPDATE public.attendance a
    SET 
      check_out_time = sr.resolved_check_out,
      is_missing_checkout = true,
      check_out_note = 'إغلاق تلقائي: نسيت تسجيل الإنصراف (Auto-closed: forgotten check-out)',
      overtime_minutes = 0
    FROM stale_records sr
    WHERE a.id = sr.id
    RETURNING a.id
  )
  SELECT count(*) INTO v_count FROM updated;

  RETURN v_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_attendance_tenant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.tenant_id IS NULL THEN
    SELECT tenant_id INTO NEW.tenant_id FROM public.users WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.set_updated_at() RESET search_path;
ALTER FUNCTION public.sync_financial_adjustments_fields() RESET search_path;
-- exact pre-PR3 EXECUTE ACLs
REVOKE ALL ON FUNCTION public.add_financial_adjustment(uuid,uuid,text,numeric,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_financial_adjustment(uuid,uuid,text,numeric,text,uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_financial_adjustment(uuid,uuid,text,numeric,text,uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.add_financial_adjustment(uuid,uuid,text,numeric,text,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_financial_adjustment(uuid,uuid,text,numeric,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.admin_provision_employee(text,text,text,text,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_provision_employee(text,text,text,text,uuid,jsonb) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_provision_employee(text,text,text,text,uuid,jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.admin_provision_employee(text,text,text,text,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_provision_employee(text,text,text,text,uuid,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.approve_shift_swap(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_shift_swap(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_shift_swap(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.approve_shift_swap(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_shift_swap(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.auth_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.auth_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.auth_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.auth_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.auth_user_role() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.auth_user_role() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_user_role() TO anon;
GRANT EXECUTE ON FUNCTION public.auth_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.auth_user_role() TO service_role;
REVOKE ALL ON FUNCTION public.auto_close_stale_attendance(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.auto_close_stale_attendance(uuid,uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.auto_close_stale_attendance(uuid,uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.auto_close_stale_attendance(uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.auto_close_stale_attendance(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.check_in_with_geofence(numeric,numeric,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_in_with_geofence(numeric,numeric,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_in_with_geofence(numeric,numeric,text) TO anon;
GRANT EXECUTE ON FUNCTION public.check_in_with_geofence(numeric,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_with_geofence(numeric,numeric,text) TO service_role;
REVOKE ALL ON FUNCTION public.check_user_role_update() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_user_role_update() TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_user_role_update() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_user_role_update() TO supabase_auth_admin;
REVOKE ALL ON FUNCTION public.claim_activation_token(text,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_activation_token(text,uuid,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_activation_token(text,uuid,text) TO anon;
GRANT EXECUTE ON FUNCTION public.claim_activation_token(text,uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_activation_token(text,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.create_tenant_and_bootstrap(text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_tenant_and_bootstrap(text,text,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_tenant_and_bootstrap(text,text,text) TO anon;
GRANT EXECUTE ON FUNCTION public.create_tenant_and_bootstrap(text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_tenant_and_bootstrap(text,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.generate_client_invitation(text,text,text,numeric,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.generate_client_invitation(text,text,text,numeric,text,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_client_invitation(text,text,text,numeric,text,text) TO anon;
GRANT EXECUTE ON FUNCTION public.generate_client_invitation(text,text,text,numeric,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_client_invitation(text,text,text,numeric,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.get_attendance_summary(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_attendance_summary(uuid,date) TO service_role;
REVOKE ALL ON FUNCTION public.get_current_by_role_manager_or_admin(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_current_by_role_manager_or_admin(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_current_by_role_manager_or_admin(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_current_by_role_manager_or_admin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_by_role_manager_or_admin(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_current_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_current_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_current_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.get_current_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.get_current_user_role() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_current_user_role() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_current_user_role() TO anon;
GRANT EXECUTE ON FUNCTION public.get_current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_user_role() TO service_role;
REVOKE ALL ON FUNCTION public.get_employee_info(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_employee_info(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.get_leaves_summary(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_leaves_summary(uuid,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_my_profile() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO service_role;
REVOKE ALL ON FUNCTION public.get_platform_metrics() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_platform_metrics() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_metrics() TO anon;
GRANT EXECUTE ON FUNCTION public.get_platform_metrics() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_platform_metrics() TO service_role;
REVOKE ALL ON FUNCTION public.guard_employee_self_approval() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_employee_self_approval() TO service_role;
REVOKE ALL ON FUNCTION public.guard_tenant_privileged_columns() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_tenant_privileged_columns() TO authenticated;
GRANT EXECUTE ON FUNCTION public.guard_tenant_privileged_columns() TO service_role;
GRANT EXECUTE ON FUNCTION public.guard_tenant_privileged_columns() TO supabase_auth_admin;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO anon;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;
REVOKE ALL ON FUNCTION public.is_current_platform_admin() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_current_platform_admin() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_current_platform_admin() TO anon;
GRANT EXECUTE ON FUNCTION public.is_current_platform_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_platform_admin() TO service_role;
REVOKE ALL ON FUNCTION public.list_tenant_directory() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_tenant_directory() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_tenant_directory() TO service_role;
REVOKE ALL ON FUNCTION public.request_salary_advance(numeric,date,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_salary_advance(numeric,date,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_salary_advance(numeric,date,text) TO anon;
GRANT EXECUTE ON FUNCTION public.request_salary_advance(numeric,date,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_salary_advance(numeric,date,text) TO service_role;
REVOKE ALL ON FUNCTION public.set_attendance_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_attendance_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_attendance_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.set_attendance_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_attendance_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.set_department_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_department_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_department_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.set_department_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_department_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.set_employee_target_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_employee_target_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_employee_target_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.set_employee_target_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_employee_target_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.set_kpi_entry_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_kpi_entry_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_kpi_entry_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.set_kpi_entry_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_kpi_entry_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.set_kpi_unit_tenant_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_kpi_unit_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_kpi_unit_tenant_id() TO anon;
GRANT EXECUTE ON FUNCTION public.set_kpi_unit_tenant_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_kpi_unit_tenant_id() TO service_role;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO anon;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;
REVOKE ALL ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.shift_swap_target_in_requester_tenant(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.sync_financial_adjustments_fields() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_financial_adjustments_fields() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_financial_adjustments_fields() TO anon;
GRANT EXECUTE ON FUNCTION public.sync_financial_adjustments_fields() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_financial_adjustments_fields() TO service_role;
REVOKE ALL ON FUNCTION public.tenant_policy_check(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_policy_check(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.tenant_policy_check(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.tenant_policy_check(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tenant_policy_check(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.validate_activation_token(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.validate_activation_token(text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_activation_token(text) TO anon;
GRANT EXECUTE ON FUNCTION public.validate_activation_token(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_activation_token(text) TO service_role;
UPDATE public.kpi_units SET tenant_id = NULL WHERE tenant_id = 'ee8bd58c-26c6-4c36-a6dc-70672ad249b1'::uuid
  AND id IN ('3468a7e3-f1b2-45eb-bebb-6c4f3ce29160','e59bdd4a-482e-4d93-a040-04c886f73b5e','dd5e2b4f-e49f-4f42-90a8-a8101f8027c5');
NOTIFY pgrst, 'reload schema';
COMMIT;
