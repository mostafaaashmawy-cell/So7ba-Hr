-- ==============================================================================
-- Migration: 20261214120000_advances_review_manager.sql
-- PR B — Manager Salary Advance Review RPC, Super Admin Cap Override & Audit
--
-- Summary:
--   1. Adds nullable reviewer tracking columns (`reviewed_by`, `reviewed_at`,
--      `rejection_reason`) to `public.advances` (additive only; no columns dropped
--      and `Advances: update by super_admin` RLS policy is NOT widened).
--   2. Adds `public.review_advance(p_advance_id, p_status, p_reason)`
--      (SECURITY DEFINER, pinned `search_path = public, pg_temp`, EXECUTE granted
--      only to `authenticated` and `service_role`):
--        - Authorizes tenant `super_admin` OR the direct-report `manager`
--          (`users.manager_id = auth.uid()`). A manager can NEVER review their
--          own advance (`v_adv.user_id <> auth.uid()`).
--        - Allows only `pending` -> `approved` | `rejected` (prevents double review).
--        - When no `tenant_settings` row exists for the tenant, enforces safe
--          defaults (`enable_advances = true`, `max_advance_percentage = 50`,
--          `advance_eligibility_day = 15`, `max_monthly_tenant_advance_budget = 0`)
--          so managers never skip caps on unconfigured tenants.
--        - Checks `tenant_settings.enable_advances` (managers blocked if disabled;
--          super_admin override recorded if disabled).
--        - On `approved`, evaluates all company rules:
--            * `advance_eligibility_day` (default 15, Africa/Cairo calendar)
--            * `basic_salary <= 0` (managers cannot approve; super_admin can override)
--            * `max_advance_percentage` (default 50% of employee `basic_salary`)
--            * `max_monthly_tenant_advance_budget` (when > 0)
--          Managers stay strictly bound by every rule above (raises 22023).
--          `super_admin` is allowed to override any cap, and every override is
--          recorded in `public.system_audit_logs` (`details.override = true` and
--          `details.override_reasons = [...]`).
--        - Writes a notification row for the employee to `public.notifications`.
--   3. Does NOT touch `request_salary_advance` or any other revoked RPC.
--
-- Apply only after owner review. Do NOT apply automatically to production.
-- Rollback file: supabase/rollback/20261214120000_advances_review_manager.rollback.sql
-- Proof script:  supabase/tests/advances_review_manager.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Additive reviewer columns on `public.advances`
-- ------------------------------------------------------------------------------
ALTER TABLE public.advances
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason text;

-- ------------------------------------------------------------------------------
-- 2. SECURITY DEFINER RPC: `public.review_advance`
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_advance(
  p_advance_id uuid,
  p_status text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_uid          uuid := auth.uid();
  v_caller_role         text;
  v_caller_tenant       uuid;
  v_adv                 record;
  v_emp_manager_id      uuid;
  v_emp_basic_salary    numeric := 0;
  v_emp_name            text;
  v_enable_advances     boolean := true;
  v_max_pct             numeric := 50;
  v_eligibility_day     integer := 15;
  v_tenant_budget       numeric := 0;
  v_cairo_today         date;
  v_adv_month           date;
  v_max_allowed         numeric := 0;
  v_emp_approved_sum    numeric := 0;
  v_tenant_approved_sum numeric := 0;
  v_override_reasons    text[] := ARRAY[]::text[];
  v_is_override         boolean := false;
  v_clean_reason        text;
  v_notif_title         text;
  v_notif_text          text;
  v_notif_type          text;
  v_has_notif_message   boolean := false;
  v_has_notif_body      boolean := false;
BEGIN
  -- NOTE: Inside SECURITY DEFINER, current_user is the function owner (postgres),
  -- so always authenticate and authorize strictly via auth.uid().
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'Security violation: authentication required to review advances.'
      USING ERRCODE = '42501';
  END IF;

  IF p_advance_id IS NULL THEN
    RAISE EXCEPTION 'Advance ID is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid advance review status; expected approved or rejected.'
      USING ERRCODE = '22023';
  END IF;

  SELECT u.role::text, u.tenant_id
    INTO v_caller_role, v_caller_tenant
  FROM public.users AS u
  WHERE u.id = v_caller_uid;

  IF NOT FOUND OR v_caller_tenant IS NULL THEN
    RAISE EXCEPTION 'Security violation: caller profile has no company assignment.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_role NOT IN ('manager', 'super_admin') THEN
    RAISE EXCEPTION 'Security violation: only a manager or company admin can review salary advances.'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize advance budget / employee cap checks per tenant
  PERFORM 1
  FROM public.tenants AS t
  WHERE t.id = v_caller_tenant
  FOR UPDATE;

  SELECT a.*
    INTO v_adv
  FROM public.advances AS a
  WHERE a.id = p_advance_id
  FOR UPDATE;

  IF NOT FOUND OR v_adv.tenant_id IS DISTINCT FROM v_caller_tenant THEN
    RAISE EXCEPTION 'Security violation: advance request not found in your company.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.manager_id, COALESCE(u.basic_salary, 0), COALESCE(u.full_name_ar, u.full_name, 'Employee')
    INTO v_emp_manager_id, v_emp_basic_salary, v_emp_name
  FROM public.users AS u
  WHERE u.id = v_adv.user_id
    AND u.tenant_id = v_caller_tenant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security violation: advance owner does not belong to your company.'
      USING ERRCODE = '42501';
  END IF;

  -- Direct-report & anti-self-review enforcement for managers
  IF v_caller_role = 'manager' THEN
    IF v_adv.user_id = v_caller_uid THEN
      RAISE EXCEPTION 'Security violation: managers cannot review their own salary advance requests.'
        USING ERRCODE = '42501';
    END IF;

    IF v_emp_manager_id IS DISTINCT FROM v_caller_uid THEN
      RAISE EXCEPTION 'Security violation: managers can only review advances of their direct reports.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_adv.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Advance request has already been reviewed (current status: %).', v_adv.status
      USING ERRCODE = '22023';
  END IF;

  -- Load tenant advance settings. Note: SELECT ... INTO sets variables to NULL when
  -- no row matches, so restore defaults explicitly on NOT FOUND so managers never
  -- bypass caps when a tenant has no tenant_settings row.
  SELECT
    COALESCE(ts.enable_advances, true),
    COALESCE(ts.max_advance_percentage, 50),
    COALESCE(ts.advance_eligibility_day, 15),
    COALESCE(ts.max_monthly_tenant_advance_budget, 0)
  INTO
    v_enable_advances,
    v_max_pct,
    v_eligibility_day,
    v_tenant_budget
  FROM public.tenant_settings AS ts
  WHERE ts.tenant_id = v_caller_tenant;

  IF NOT FOUND THEN
    v_enable_advances := true;
    v_max_pct := 50;
    v_eligibility_day := 15;
    v_tenant_budget := 0;
  END IF;

  IF v_enable_advances IS FALSE THEN
    IF v_caller_role = 'manager' THEN
      RAISE EXCEPTION 'Salary advances are currently disabled in company settings / ميزة السلف غير مفعلة حالياً في إعدادات الشركة.'
        USING ERRCODE = '22023';
    ELSIF p_status = 'approved' THEN
      v_override_reasons := array_append(v_override_reasons, 'advances_feature_disabled');
    END IF;
  END IF;

  -- Server-side company rule verification on approval:
  --   - Managers stay strictly bound by all caps and rules.
  --   - Super Admins may override caps, with every override recorded in system_audit_logs.
  IF p_status = 'approved' THEN
    v_cairo_today := (now() AT TIME ZONE 'Africa/Cairo')::date;
    v_adv_month := date_trunc(
      'month',
      COALESCE(v_adv.month, (COALESCE(v_adv.created_at, now()) AT TIME ZONE 'Africa/Cairo')::date)
    )::date;

    -- 1. Eligibility day check (within current/future Cairo calendar month)
    IF v_adv_month >= date_trunc('month', v_cairo_today)::date
       AND EXTRACT(DAY FROM v_cairo_today)::integer < v_eligibility_day
    THEN
      IF v_caller_role = 'manager' THEN
        RAISE EXCEPTION 'Advance requests open on day % of the month / طلبات السلف تفتح ابتداءً من يوم % من كل شهر.',
          v_eligibility_day, v_eligibility_day
          USING ERRCODE = '22023';
      ELSE
        v_override_reasons := array_append(v_override_reasons, 'before_eligibility_day');
      END IF;
    END IF;

    -- 2. Explicit basic_salary <= 0 check
    IF COALESCE(v_emp_basic_salary, 0) <= 0 THEN
      IF v_caller_role = 'manager' THEN
        RAISE EXCEPTION 'Managers cannot approve an advance when employee basic salary is 0 EGP; Super Admin override required / لا يمكن للمدير اعتماد سلفة لموظف راتبه الأساسي 0 ج.م (يتطلب اعتماد المشرف العام).'
          USING ERRCODE = '22023';
      ELSE
        v_override_reasons := array_append(v_override_reasons, 'zero_basic_salary');
      END IF;
    END IF;

    -- 3. Per-employee monthly salary percentage cap
    v_max_allowed := ROUND(GREATEST(COALESCE(v_emp_basic_salary, 0), 0) * (v_max_pct / 100.0));

    SELECT COALESCE(SUM(a.amount), 0)
      INTO v_emp_approved_sum
    FROM public.advances AS a
    WHERE a.tenant_id = v_caller_tenant
      AND a.user_id = v_adv.user_id
      AND a.id <> v_adv.id
      AND a.status = 'approved'
      AND date_trunc(
            'month',
            COALESCE(a.month, (COALESCE(a.created_at, now()) AT TIME ZONE 'Africa/Cairo')::date)
          )::date = v_adv_month;

    IF (v_emp_approved_sum + COALESCE(v_adv.amount, 0)) > v_max_allowed THEN
      IF v_caller_role = 'manager' THEN
        RAISE EXCEPTION 'Amount exceeds employee monthly advance limit (% EGP) / المبلغ يتجاوز الحد الأقصى الشهري للسلف (% ج.م).',
          v_max_allowed, v_max_allowed
          USING ERRCODE = '22023';
      ELSE
        v_override_reasons := array_append(v_override_reasons, 'exceeds_employee_salary_cap');
      END IF;
    END IF;

    -- 4. Company-wide monthly advance budget cap (when configured > 0)
    IF v_tenant_budget > 0 THEN
      SELECT COALESCE(SUM(a.amount), 0)
        INTO v_tenant_approved_sum
      FROM public.advances AS a
      WHERE a.tenant_id = v_caller_tenant
        AND a.id <> v_adv.id
        AND a.status = 'approved'
        AND COALESCE(a.month, (COALESCE(a.created_at, now()) AT TIME ZONE 'Africa/Cairo')::date) >= v_adv_month
        AND COALESCE(a.month, (COALESCE(a.created_at, now()) AT TIME ZONE 'Africa/Cairo')::date) < (v_adv_month + interval '1 month')::date;

      IF (v_tenant_approved_sum + COALESCE(v_adv.amount, 0)) > v_tenant_budget THEN
        IF v_caller_role = 'manager' THEN
          RAISE EXCEPTION 'Company monthly advance budget limit (% EGP) reached / تم استهلاك ميزانية سلف الشركة الشهرية المعتمدة (% ج.م).',
            v_tenant_budget, v_tenant_budget
            USING ERRCODE = '22023';
        ELSE
          v_override_reasons := array_append(v_override_reasons, 'exceeds_company_monthly_budget');
        END IF;
      END IF;
    END IF;
  END IF;

  v_is_override := COALESCE(array_length(v_override_reasons, 1), 0) > 0;

  v_clean_reason := CASE
    WHEN p_status = 'rejected' THEN NULLIF(btrim(COALESCE(p_reason, '')), '')
    ELSE NULL
  END;

  UPDATE public.advances
     SET status           = p_status,
         reviewed_by      = v_caller_uid,
         reviewed_at      = now(),
         rejection_reason = v_clean_reason
   WHERE id = p_advance_id
     AND tenant_id = v_caller_tenant;

  -- Write audit trail entry matching lib/utils/auditLogger.ts (with explicit override flag)
  INSERT INTO public.system_audit_logs (
    tenant_id,
    actor_id,
    action_type,
    entity_name,
    target_entity,
    entity_id,
    target_id,
    old_values,
    new_values,
    details
  )
  VALUES (
    v_caller_tenant,
    v_caller_uid,
    CASE WHEN p_status = 'approved' THEN 'APPROVE_ADVANCE' ELSE 'REJECT_ADVANCE' END,
    'advances',
    'advances',
    p_advance_id::text,
    p_advance_id::text,
    jsonb_build_object('status', v_adv.status),
    jsonb_build_object(
      'status', p_status,
      'reviewed_by', v_caller_uid,
      'rejection_reason', v_clean_reason,
      'override', v_is_override
    ),
    jsonb_build_object(
      'employee_id', v_adv.user_id,
      'employee_name', v_emp_name,
      'amount', v_adv.amount,
      'month', v_adv.month,
      'status', p_status,
      'rejection_reason', v_clean_reason,
      'override', v_is_override,
      'override_reasons', to_jsonb(v_override_reasons)
    )
  );

  -- Notify the employee inside the same tenant (supports `message` and/or legacy `body` column)
  v_notif_title := CASE
    WHEN p_status = 'approved' THEN 'تم اعتماد طلب السلفة / Salary Advance Approved'
    ELSE 'تم رفض طلب السلفة / Salary Advance Rejected'
  END;
  v_notif_text := CASE
    WHEN p_status = 'approved' THEN
      format('تمت الموافقة على طلب السلفة بقيمة %s ج.م. / Your salary advance of %s EGP has been approved.', v_adv.amount, v_adv.amount)
    ELSE
      format(
        'تم رفض طلب السلفة بقيمة %s ج.م.%s / Your salary advance of %s EGP was rejected.%s',
        v_adv.amount,
        CASE WHEN v_clean_reason IS NOT NULL THEN ' السبب: ' || v_clean_reason ELSE '' END,
        v_adv.amount,
        CASE WHEN v_clean_reason IS NOT NULL THEN ' Reason: ' || v_clean_reason ELSE '' END
      )
  END;
  v_notif_type := CASE WHEN p_status = 'approved' THEN 'success' ELSE 'error' END;

  SELECT
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'message'
    ),
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'body'
    )
  INTO v_has_notif_message, v_has_notif_body;

  IF v_has_notif_message AND v_has_notif_body THEN
    EXECUTE
      'INSERT INTO public.notifications (tenant_id, user_id, title, message, body, type, is_read)
       VALUES ($1, $2, $3, $4, $4, $5, false)'
      USING v_caller_tenant, v_adv.user_id, v_notif_title, v_notif_text, v_notif_type;
  ELSIF v_has_notif_message THEN
    EXECUTE
      'INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read)
       VALUES ($1, $2, $3, $4, $5, false)'
      USING v_caller_tenant, v_adv.user_id, v_notif_title, v_notif_text, v_notif_type;
  ELSIF v_has_notif_body THEN
    EXECUTE
      'INSERT INTO public.notifications (tenant_id, user_id, title, body, type, is_read)
       VALUES ($1, $2, $3, $4, $5, false)'
      USING v_caller_tenant, v_adv.user_id, v_notif_title, v_notif_text, v_notif_type;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'advance_id', p_advance_id,
    'status', p_status,
    'reviewed_by', v_caller_uid,
    'rejection_reason', v_clean_reason,
    'override', v_is_override,
    'override_reasons', to_jsonb(v_override_reasons)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_advance(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.review_advance(uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.review_advance(uuid, text, text) TO authenticated, service_role;

-- ==============================================================================
-- HOW TO ROLL BACK
-- Run `supabase/rollback/20261214120000_advances_review_manager.rollback.sql` to
-- drop `public.review_advance(uuid, text, text)`. Per Hard Rule 2 (never drop a
-- column on business tables), the nullable `reviewed_by`, `reviewed_at`, and
-- `rejection_reason` columns on `public.advances` are left intact and harmless.
-- ==============================================================================
