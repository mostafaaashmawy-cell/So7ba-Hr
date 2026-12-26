-- ==============================================================================
-- Rollback: 20261226120000_rls_direct_report_scope_and_swap_guard.rollback.sql
-- Restores tenant-wide manager SELECT on the listed tables and the previous
-- request_shift_swap body from 20261225120000.
-- Does NOT drop is_direct_report, list_tenant_directory, or swap rows.
-- Does NOT touch "Users: always read own profile" or
-- "Platform Admins can view all users".
-- ==============================================================================

DROP POLICY IF EXISTS "Eval: select with tenant scope" ON public.evaluations;
CREATE POLICY "Eval: select with tenant scope" ON public.evaluations
    FOR SELECT USING (tenant_id = public.auth_tenant_id());

DROP POLICY IF EXISTS "FinAdj: select with tenant scope" ON public.financial_adjustments;
CREATE POLICY "FinAdj: select with tenant scope" ON public.financial_adjustments
    FOR SELECT USING (tenant_id = public.auth_tenant_id());

DROP POLICY IF EXISTS "Targets: select with tenant scope" ON public.employee_targets;
CREATE POLICY "Targets: select with tenant scope" ON public.employee_targets
    FOR SELECT USING (tenant_id = public.auth_tenant_id());

DROP POLICY IF EXISTS "KPI: select with tenant scope" ON public.kpi_entries;
CREATE POLICY "KPI: select with tenant scope" ON public.kpi_entries
    FOR SELECT USING (
        user_id = auth.uid()
        OR (tenant_id = public.auth_tenant_id() AND public.auth_user_role() IN ('manager', 'super_admin'))
    );

DROP POLICY IF EXISTS "Attendance: select with tenant scope" ON public.attendance;
CREATE POLICY "Attendance: select with tenant scope" ON public.attendance
    FOR SELECT USING (
        user_id = auth.uid()
        OR (tenant_id = public.auth_tenant_id() AND public.auth_user_role() IN ('manager', 'super_admin'))
    );

DROP POLICY IF EXISTS "Leaves: select with tenant scope" ON public.leaves_permissions;
CREATE POLICY "Leaves: select with tenant scope" ON public.leaves_permissions
    FOR SELECT USING (
        user_id = auth.uid()
        OR (tenant_id = public.auth_tenant_id() AND public.auth_user_role() IN ('manager', 'super_admin'))
    );

DROP POLICY IF EXISTS "Advances: select with tenant scope" ON public.advances;
CREATE POLICY "Advances: select with tenant scope" ON public.advances
    FOR SELECT USING (
        user_id = auth.uid()
        OR (tenant_id = public.auth_tenant_id() AND public.auth_user_role() IN ('manager', 'super_admin'))
    );

DROP POLICY IF EXISTS "Payroll records: select scope" ON public.payroll_records;
CREATE POLICY "Payroll records: select scope"
ON public.payroll_records FOR SELECT TO authenticated
USING (
    tenant_id = public.auth_tenant_id()
    AND (
        user_id = auth.uid()
        OR public.auth_user_role() IN ('manager', 'super_admin')
    )
);

DROP POLICY IF EXISTS "Users: select with tenant scope" ON public.users;
CREATE POLICY "Users: select with tenant scope" ON public.users
    FOR SELECT USING (
        auth.uid() = id
        OR (
            public.auth_tenant_id() IS NOT NULL
            AND tenant_id = public.auth_tenant_id()
            AND public.auth_user_role() IN ('manager', 'super_admin')
        )
    );

DROP POLICY IF EXISTS "SwapReqs: members view own tenant" ON public.shift_swap_requests;
CREATE POLICY "SwapReqs: members view own tenant" ON public.shift_swap_requests
    FOR SELECT USING (tenant_id = public.auth_tenant_id());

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
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
    END IF;

    SELECT tenant_id INTO v_tenant FROM public.users WHERE id = v_uid;
    IF v_tenant IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'User has no tenant assignment.');
    END IF;

    IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose a different colleague to swap with.');
    END IF;

    IF p_swap_date IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap date is required.');
    END IF;

    SELECT tenant_id INTO v_target_tenant FROM public.users WHERE id = p_target_user_id;
    IF v_target_tenant IS DISTINCT FROM v_tenant THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap target must belong to the same company.');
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
        RETURN jsonb_build_object('success', false, 'error', 'An open swap request already exists for this colleague and date.');
    END IF;

    v_requester_shift := public.resolve_effective_shift_id(v_uid, p_swap_date);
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
