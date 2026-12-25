-- ==============================================================================
-- Migration: 20261225220000_manager_shift_roster_and_swap_review.sql
-- Managers may edit the weekly roster and review in-team shift swaps for their
-- direct reports only. Shift template writes stay super_admin-only.
-- super_admin keeps company-wide override on shifts, roster, and swaps.
--
-- Depends on: 20261225120000_shift_assignments_swaps_and_cairo_autoclose.sql
-- Rollback:   supabase/rollback/20261225220000_manager_shift_roster_and_swap_review.rollback.sql
--
-- Does NOT modify: add_financial_adjustment, get_attendance_summary,
-- get_leaves_summary, get_employee_info, wa_resolve_actor, request_salary_advance,
-- check_in_with_geofence, get_platform_metrics, generate_client_invitation,
-- claim_activation_token, create_tenant_and_bootstrap, handle_new_user,
-- admin_provision_employee.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Keep shift definition writes strictly super_admin-only
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Shifts: super_admin manage" ON public.shifts;
CREATE POLICY "Shifts: super_admin manage" ON public.shifts
    FOR ALL
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    )
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

-- ------------------------------------------------------------------------------
-- 2. Managers may INSERT / UPDATE / DELETE roster rows for direct reports only
--    super_admin policies from 20261225120000 remain in place (tenant-wide CRUD).
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "ShiftAsg: manager insert direct reports" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: manager insert direct reports" ON public.shift_assignments
    FOR INSERT
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'manager'
        AND EXISTS (
            SELECT 1
            FROM public.users AS r
            WHERE r.id = shift_assignments.user_id
              AND r.tenant_id = shift_assignments.tenant_id
              AND r.manager_id = (SELECT auth.uid())
        )
    );

DROP POLICY IF EXISTS "ShiftAsg: manager update direct reports" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: manager update direct reports" ON public.shift_assignments
    FOR UPDATE
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'manager'
        AND EXISTS (
            SELECT 1
            FROM public.users AS r
            WHERE r.id = shift_assignments.user_id
              AND r.tenant_id = shift_assignments.tenant_id
              AND r.manager_id = (SELECT auth.uid())
        )
    )
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'manager'
        AND EXISTS (
            SELECT 1
            FROM public.users AS r
            WHERE r.id = shift_assignments.user_id
              AND r.tenant_id = shift_assignments.tenant_id
              AND r.manager_id = (SELECT auth.uid())
        )
    );

DROP POLICY IF EXISTS "ShiftAsg: manager delete direct reports" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: manager delete direct reports" ON public.shift_assignments
    FOR DELETE
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'manager'
        AND EXISTS (
            SELECT 1
            FROM public.users AS r
            WHERE r.id = shift_assignments.user_id
              AND r.tenant_id = shift_assignments.tenant_id
              AND r.manager_id = (SELECT auth.uid())
        )
    );

-- ------------------------------------------------------------------------------
-- 3. Team-scope helper used by swap review (SECURITY DEFINER, not a public API)
--    A person is in the manager's team when they are the manager or a direct report
--    in the same tenant.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_swap_person_in_manager_team(
    p_manager_id uuid,
    p_tenant_id uuid,
    p_person_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.users AS person
        WHERE person.id = p_person_id
          AND person.tenant_id = p_tenant_id
          AND (
              person.id = p_manager_id
              OR person.manager_id = p_manager_id
          )
    );
$$;

REVOKE ALL ON FUNCTION public.shift_swap_person_in_manager_team(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shift_swap_person_in_manager_team(uuid, uuid, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.shift_swap_person_in_manager_team(uuid, uuid, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.shift_swap_person_in_manager_team(uuid, uuid, uuid) TO service_role;

-- ------------------------------------------------------------------------------
-- 4. Peer-accept notification: in-team swaps can now be reviewed by the manager
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_shift_swap_peer(
    p_swap_id uuid,
    p_accept boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_tenant uuid;
    v_swap public.shift_swap_requests%ROWTYPE;
    v_next text;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
    END IF;

    SELECT tenant_id INTO v_tenant FROM public.users WHERE id = v_uid;
    IF v_tenant IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'User has no tenant assignment.');
    END IF;

    SELECT * INTO v_swap
    FROM public.shift_swap_requests
    WHERE id = p_swap_id
      AND tenant_id = v_tenant
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap request not found.');
    END IF;

    IF v_swap.target_user_id IS DISTINCT FROM v_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only the target colleague can accept or decline this swap.');
    END IF;

    IF v_swap.status IS DISTINCT FROM 'pending_peer' THEN
        RETURN jsonb_build_object('success', false, 'error', 'This swap is not awaiting a colleague response.');
    END IF;

    v_next := CASE WHEN COALESCE(p_accept, false) THEN 'pending_admin' ELSE 'declined_by_peer' END;

    UPDATE public.shift_swap_requests
       SET status = v_next,
           peer_responded_at = now()
     WHERE id = p_swap_id;

    PERFORM public.insert_shift_notification(
        v_tenant,
        v_swap.requester_id,
        CASE WHEN v_next = 'pending_admin'
            THEN 'Swap Accepted by Colleague / قبل الزميل التبديل'
            ELSE 'Swap Declined by Colleague / رفض الزميل التبديل'
        END,
        CASE WHEN v_next = 'pending_admin'
            THEN 'Your colleague accepted the shift swap. It is now awaiting manager or Super Admin approval. / قبل زميلك تبديل الوردية وهو الآن بانتظار اعتماد المدير أو المشرف العام.'
            ELSE 'Your colleague declined the shift swap. / رفض زميلك طلب تبديل الوردية.'
        END,
        CASE WHEN v_next = 'pending_admin' THEN 'info' ELSE 'warning' END
    );

    RETURN jsonb_build_object('success', true, 'swap_id', p_swap_id, 'status', v_next);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_shift_swap_peer(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.respond_shift_swap_peer(uuid, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.respond_shift_swap_peer(uuid, boolean) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. RPC: manager (direct team) or super_admin (tenant-wide) swap review
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_shift_swap(
    p_swap_id uuid,
    p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_tenant uuid;
    v_swap public.shift_swap_requests%ROWTYPE;
    v_requester_shift uuid;
    v_target_shift uuid;
    v_requester_tenant uuid;
    v_target_tenant uuid;
    v_in_team boolean := false;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Authentication required. / يلزم تسجيل الدخول.',
            'error_code', 'unauthenticated'
        );
    END IF;

    SELECT role::text, tenant_id INTO v_role, v_tenant
    FROM public.users WHERE id = v_uid;

    IF v_tenant IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'User has no tenant assignment. / لا توجد شركة مرتبطة بهذا الحساب.',
            'error_code', 'no_tenant'
        );
    END IF;

    IF v_role IS DISTINCT FROM 'super_admin' AND v_role IS DISTINCT FROM 'manager' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Only a manager or super_admin can approve or reject shift swaps. / اعتماد أو رفض تبديل الورديات متاح للمدير أو المشرف العام فقط.',
            'error_code', 'forbidden_role'
        );
    END IF;

    IF p_status IS NULL OR p_status NOT IN ('approved', 'rejected') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Review status must be approved or rejected. / حالة المراجعة يجب أن تكون اعتماد أو رفض.',
            'error_code', 'invalid_status'
        );
    END IF;

    SELECT * INTO v_swap
    FROM public.shift_swap_requests
    WHERE id = p_swap_id
      AND tenant_id = v_tenant
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Swap request not found. / طلب التبديل غير موجود.',
            'error_code', 'not_found'
        );
    END IF;

    SELECT tenant_id INTO v_requester_tenant FROM public.users WHERE id = v_swap.requester_id;
    SELECT tenant_id INTO v_target_tenant FROM public.users WHERE id = v_swap.target_user_id;

    IF v_requester_tenant IS DISTINCT FROM v_tenant OR v_target_tenant IS DISTINCT FROM v_tenant THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Swap participants must belong to the same company. / طرفا التبديل يجب أن ينتميا لنفس الشركة.',
            'error_code', 'cross_tenant'
        );
    END IF;

    IF v_role = 'manager' THEN
        -- Managers may finalize pending_admin or legacy pending only.
        IF v_swap.status NOT IN ('pending_admin', 'pending') THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Managers can only approve or reject swaps that are awaiting review. / يمكن للمدير اعتماد أو رفض طلبات التبديل التي بانتظار المراجعة فقط.',
                'error_code', 'swap_not_reviewable'
            );
        END IF;

        v_in_team :=
            public.shift_swap_person_in_manager_team(v_uid, v_tenant, v_swap.requester_id)
            AND public.shift_swap_person_in_manager_team(v_uid, v_tenant, v_swap.target_user_id);

        IF NOT v_in_team THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'This swap crosses teams and requires Super Admin approval. / هذا التبديل يشمل موظفاً خارج فريقك ويتطلب موافقة المشرف العام.',
                'error_code', 'cross_team_requires_super_admin'
            );
        END IF;
    ELSE
        -- super_admin retains override, including legacy pending_peer rows.
        IF v_swap.status NOT IN ('pending_admin', 'pending', 'pending_peer') THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Swap request not found or already processed. / طلب التبديل غير موجود أو تمت معالجته.',
                'error_code', 'already_processed'
            );
        END IF;
    END IF;

    IF p_status = 'approved' THEN
        v_requester_shift := COALESCE(
            v_swap.requester_shift_id,
            public.resolve_effective_shift_id(v_swap.requester_id, v_swap.requested_date)
        );
        v_target_shift := COALESCE(
            v_swap.target_shift_id,
            public.resolve_effective_shift_id(v_swap.target_user_id, v_swap.requested_date)
        );

        IF v_requester_shift IS NULL OR v_target_shift IS NULL THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Both employees must have a shift assigned on the swap date. / يجب أن يكون لكل من الموظفين وردية في تاريخ التبديل.',
                'error_code', 'missing_shift'
            );
        END IF;

        INSERT INTO public.shift_assignments (
            tenant_id, user_id, shift_id, assignment_date, source, swap_id, updated_at
        ) VALUES
            (v_tenant, v_swap.requester_id, v_target_shift, v_swap.requested_date, 'swap', v_swap.id, now()),
            (v_tenant, v_swap.target_user_id, v_requester_shift, v_swap.requested_date, 'swap', v_swap.id, now())
        ON CONFLICT (tenant_id, user_id, assignment_date)
        DO UPDATE SET
            shift_id = EXCLUDED.shift_id,
            source = 'swap',
            swap_id = EXCLUDED.swap_id,
            updated_at = now();
    END IF;

    UPDATE public.shift_swap_requests
       SET status = p_status,
           reviewed_by = v_uid,
           reviewed_at = now(),
           requester_shift_id = COALESCE(requester_shift_id, v_requester_shift),
           target_shift_id = COALESCE(target_shift_id, v_target_shift)
     WHERE id = p_swap_id;

    INSERT INTO public.system_audit_logs (tenant_id, actor_id, action_type, entity_name, entity_id, details)
    VALUES (
        v_tenant,
        v_uid,
        CASE WHEN p_status = 'approved' THEN 'APPROVE_SHIFT_SWAP' ELSE 'REJECT_SHIFT_SWAP' END,
        'shift_swap_requests',
        p_swap_id::text,
        jsonb_build_object(
            'requester_id', v_swap.requester_id,
            'target_user_id', v_swap.target_user_id,
            'requested_date', v_swap.requested_date,
            'requester_shift_id', COALESCE(v_requester_shift, v_swap.requester_shift_id),
            'target_shift_id', COALESCE(v_target_shift, v_swap.target_shift_id),
            'status', p_status,
            'applied_to', 'shift_assignments',
            'reviewer_role', v_role,
            'reviewed_by_manager', v_role = 'manager',
            'reviewed_by_super_admin', v_role = 'super_admin'
        )
    );

    PERFORM public.insert_shift_notification(
        v_tenant,
        v_swap.requester_id,
        CASE WHEN p_status = 'approved' THEN 'Shift Swap Approved' ELSE 'Shift Swap Rejected' END,
        CASE WHEN p_status = 'approved'
            THEN 'Your shift swap request has been approved for the selected date.'
            ELSE 'Your shift swap request has been rejected.'
        END,
        CASE WHEN p_status = 'approved' THEN 'success' ELSE 'error' END
    );
    PERFORM public.insert_shift_notification(
        v_tenant,
        v_swap.target_user_id,
        CASE WHEN p_status = 'approved' THEN 'Shift Swap Approved' ELSE 'Shift Swap Rejected' END,
        CASE WHEN p_status = 'approved'
            THEN 'A shift swap involving you has been approved for the selected date.'
            ELSE 'A shift swap involving you has been rejected.'
        END,
        CASE WHEN p_status = 'approved' THEN 'info' ELSE 'warning' END
    );

    RETURN jsonb_build_object(
        'success', true,
        'swap_id', p_swap_id,
        'status', p_status,
        'reviewed_by', v_uid,
        'reviewer_role', v_role
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.review_shift_swap(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.review_shift_swap(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.review_shift_swap(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.approve_shift_swap(p_swap_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN public.review_shift_swap(p_swap_id, 'approved');
END;
$$;

REVOKE ALL ON FUNCTION public.approve_shift_swap(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_shift_swap(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.approve_shift_swap(uuid) TO authenticated, service_role;
