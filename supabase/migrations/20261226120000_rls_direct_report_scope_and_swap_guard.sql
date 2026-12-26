-- ==============================================================================
-- Migration: 20261226120000_rls_direct_report_scope_and_swap_guard.sql
-- Tighten SELECT RLS to employee-own / manager-direct-report / super_admin-tenant
-- scope, and reject past-date or unassigned-shift swap requests.
--
-- SELECT policies updated:
--   evaluations            "Eval: select with tenant scope"
--   financial_adjustments  "FinAdj: select with tenant scope"
--   employee_targets       "Targets: select with tenant scope"
--   kpi_entries            "KPI: select with tenant scope"
--   attendance             "Attendance: select with tenant scope"
--   leaves_permissions     "Leaves: select with tenant scope"
--   advances               "Advances: select with tenant scope"
--   payroll_records        "Payroll records: select scope" (kept TO authenticated)
--   users                  "Users: select with tenant scope"
--   shift_swap_requests    "SwapReqs: members view own tenant"
--
-- users SELECT compares manager_id = auth.uid() directly (no users subquery)
-- so this policy cannot recurse. Other tables use SECURITY DEFINER helpers
-- auth_tenant_id(), auth_user_role(), and is_direct_report(uuid).
--
-- Left intact:
--   "Users: always read own profile" (if present)
--   "Platform Admins can view all users"
--   shift_assignments SELECT (swap previews still need colleague date overrides)
--
-- Also replaces request_shift_swap so a swap cannot be requested for a past
-- Africa/Cairo date or when the requester has no effective shift that day.
--
-- Does NOT modify: add_financial_adjustment, get_attendance_summary,
-- get_leaves_summary, get_employee_info, wa_resolve_actor, request_salary_advance,
-- check_in_with_geofence, get_platform_metrics, generate_client_invitation,
-- claim_activation_token, create_tenant_and_bootstrap, handle_new_user,
-- admin_provision_employee.
--
-- Apply only after owner review. Do NOT apply automatically to production.
-- Rollback: supabase/rollback/20261226120000_rls_direct_report_scope_and_swap_guard.rollback.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Shared SELECT shape for tables keyed by user_id
--    employee  -> own rows
--    manager   -> own rows + direct reports
--    super_admin -> whole tenant
-- ------------------------------------------------------------------------------

DROP POLICY IF EXISTS "Eval: select with tenant scope" ON public.evaluations;
CREATE POLICY "Eval: select with tenant scope" ON public.evaluations
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "FinAdj: select with tenant scope" ON public.financial_adjustments;
CREATE POLICY "FinAdj: select with tenant scope" ON public.financial_adjustments
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Targets: select with tenant scope" ON public.employee_targets;
CREATE POLICY "Targets: select with tenant scope" ON public.employee_targets
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "KPI: select with tenant scope" ON public.kpi_entries;
CREATE POLICY "KPI: select with tenant scope" ON public.kpi_entries
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Attendance: select with tenant scope" ON public.attendance;
CREATE POLICY "Attendance: select with tenant scope" ON public.attendance
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Leaves: select with tenant scope" ON public.leaves_permissions;
CREATE POLICY "Leaves: select with tenant scope" ON public.leaves_permissions
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Advances: select with tenant scope" ON public.advances;
CREATE POLICY "Advances: select with tenant scope" ON public.advances
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

DROP POLICY IF EXISTS "Payroll records: select scope" ON public.payroll_records;
CREATE POLICY "Payroll records: select scope" ON public.payroll_records
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      user_id = (SELECT auth.uid())
      OR (SELECT public.auth_user_role()) = 'super_admin'
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 2. users SELECT — no users subquery (avoids RLS recursion)
--    Keep "Users: always read own profile" and
--    "Platform Admins can view all users" untouched.
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users: select with tenant scope" ON public.users;
CREATE POLICY "Users: select with tenant scope" ON public.users
  FOR SELECT
  USING (
    id = (SELECT auth.uid())
    OR (
      tenant_id = (SELECT public.auth_tenant_id())
      AND (
        (SELECT public.auth_user_role()) = 'super_admin'
        OR (
          (SELECT public.auth_user_role()) = 'manager'
          AND manager_id = (SELECT auth.uid())
        )
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 3. shift_swap_requests SELECT
--    employee    -> swaps they requested or were asked to join
--    manager     -> swaps involving self or a direct report
--    super_admin -> all tenant swaps
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "SwapReqs: members view own tenant" ON public.shift_swap_requests;
CREATE POLICY "SwapReqs: members view own tenant" ON public.shift_swap_requests
  FOR SELECT
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR requester_id = (SELECT auth.uid())
      OR target_user_id = (SELECT auth.uid())
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND (
          public.is_direct_report(requester_id)
          OR public.is_direct_report(target_user_id)
        )
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 4. request_shift_swap: reject past Cairo dates and missing requester shift
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_shift_swap(
    p_target_user_id uuid,
    p_swap_date date,
    p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_tenant uuid;
    v_target_tenant uuid;
    v_requester_shift uuid;
    v_target_shift uuid;
    v_id uuid;
    v_today_cairo date;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authentication required. / يلزم تسجيل الدخول.');
    END IF;

    SELECT tenant_id INTO v_tenant FROM public.users WHERE id = v_uid;
    IF v_tenant IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'User has no tenant assignment. / لا توجد شركة مرتبطة بهذا الحساب.');
    END IF;

    IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose a different colleague to swap with. / اختر زميلاً آخر للتبديل معه.');
    END IF;

    IF p_swap_date IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap date is required. / تاريخ التبديل مطلوب.');
    END IF;

    v_today_cairo := (CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Cairo')::date;
    IF p_swap_date < v_today_cairo THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Cannot request a shift swap for a past date. / لا يمكن طلب تبديل وردية لتاريخ سابق.'
        );
    END IF;

    SELECT tenant_id INTO v_target_tenant FROM public.users WHERE id = p_target_user_id;
    IF v_target_tenant IS DISTINCT FROM v_tenant THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap target must belong to the same company. / يجب أن ينتمي الزميل إلى نفس الشركة.');
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.shift_swap_requests
        WHERE tenant_id = v_tenant
          AND requested_date = p_swap_date
          AND status IN ('pending', 'pending_peer', 'pending_admin')
          AND (
              (requester_id = v_uid AND target_user_id = p_target_user_id)
              OR (requester_id = p_target_user_id AND target_user_id = v_uid)
          )
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'An open swap request already exists for this colleague and date. / يوجد طلب تبديل مفتوح بالفعل مع هذا الزميل في هذا التاريخ.');
    END IF;

    v_requester_shift := public.resolve_effective_shift_id(v_uid, p_swap_date);
    IF v_requester_shift IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'You have no assigned shift on this date, so a swap cannot be requested. / ليس لديك وردية معيّنة في هذا التاريخ، لذلك لا يمكن طلب التبديل.'
        );
    END IF;

    v_target_shift := public.resolve_effective_shift_id(p_target_user_id, p_swap_date);

    INSERT INTO public.shift_swap_requests (
        tenant_id, requester_id, target_user_id, requested_date,
        requester_shift_id, target_shift_id, status, notes
    ) VALUES (
        v_tenant, v_uid, p_target_user_id, p_swap_date,
        v_requester_shift, v_target_shift, 'pending_peer', NULLIF(btrim(COALESCE(p_notes, '')), '')
    )
    RETURNING id INTO v_id;

    PERFORM public.insert_shift_notification(
        v_tenant,
        p_target_user_id,
        'Shift Swap Request / طلب تبديل وردية',
        'A colleague asked to swap shifts with you. Please accept or decline. / طلب زميل تبديل الوردية معك. يرجى القبول أو الرفض.',
        'info'
    );

    RETURN jsonb_build_object(
        'success', true,
        'swap_id', v_id,
        'status', 'pending_peer',
        'requester_shift_id', v_requester_shift,
        'target_shift_id', v_target_shift
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.request_shift_swap(uuid, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.request_shift_swap(uuid, date, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.request_shift_swap(uuid, date, text) TO authenticated, service_role;
