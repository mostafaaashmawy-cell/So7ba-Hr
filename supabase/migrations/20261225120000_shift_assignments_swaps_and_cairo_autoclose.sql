-- ==============================================================================
-- Migration: 20261225120000_shift_assignments_swaps_and_cairo_autoclose.sql
-- Date-based shift roster, 2-step swap workflow, and Cairo-local auto-close.
--
-- Preserves existing `shifts`, `users.shift_id`, and `shift_swap_requests` rows.
-- Does NOT modify: add_financial_adjustment, get_attendance_summary,
-- get_leaves_summary, get_employee_info, wa_resolve_actor, request_salary_advance,
-- check_in_with_geofence, get_platform_metrics, generate_client_invitation,
-- claim_activation_token, create_tenant_and_bootstrap, handle_new_user,
-- admin_provision_employee.
--
-- Rollback: supabase/rollback/20261225120000_shift_assignments_swaps_and_cairo_autoclose.rollback.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Date-based shift roster
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shift_assignments (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID        NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    user_id          UUID        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    shift_id         UUID        NOT NULL REFERENCES public.shifts(id) ON DELETE CASCADE,
    assignment_date  DATE        NOT NULL,
    source           TEXT        NOT NULL DEFAULT 'roster'
                     CHECK (source IN ('roster', 'swap')),
    swap_id          UUID        REFERENCES public.shift_swap_requests(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT shift_assignments_tenant_user_date_key UNIQUE (tenant_id, user_id, assignment_date)
);

CREATE INDEX IF NOT EXISTS idx_shift_assignments_tenant_date
    ON public.shift_assignments (tenant_id, assignment_date);
CREATE INDEX IF NOT EXISTS idx_shift_assignments_user_date
    ON public.shift_assignments (user_id, assignment_date);
CREATE INDEX IF NOT EXISTS idx_shift_assignments_swap_id
    ON public.shift_assignments (swap_id);

ALTER TABLE public.shift_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ShiftAsg: select scoped" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: select scoped" ON public.shift_assignments
    FOR SELECT
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (
            user_id = (SELECT auth.uid())
            OR (SELECT public.auth_user_role()) = 'super_admin'
            OR (
                (SELECT public.auth_user_role()) = 'manager'
                AND EXISTS (
                    SELECT 1
                    FROM public.users AS report
                    WHERE report.id = shift_assignments.user_id
                      AND report.tenant_id = shift_assignments.tenant_id
                      AND report.manager_id = (SELECT auth.uid())
                )
            )
            OR EXISTS (
                SELECT 1
                FROM public.shift_swap_requests AS sw
                WHERE sw.tenant_id = shift_assignments.tenant_id
                  AND sw.requested_date = shift_assignments.assignment_date
                  AND (
                      (sw.requester_id = (SELECT auth.uid()) AND sw.target_user_id = shift_assignments.user_id)
                      OR (sw.target_user_id = (SELECT auth.uid()) AND sw.requester_id = shift_assignments.user_id)
                  )
            )
            -- Employees need a colleague's date override when proposing a swap.
            OR (SELECT public.auth_user_role()) = 'employee'
        )
    );

DROP POLICY IF EXISTS "ShiftAsg: super_admin insert" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: super_admin insert" ON public.shift_assignments
    FOR INSERT
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

DROP POLICY IF EXISTS "ShiftAsg: super_admin update" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: super_admin update" ON public.shift_assignments
    FOR UPDATE
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    )
    WITH CHECK (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

DROP POLICY IF EXISTS "ShiftAsg: super_admin delete" ON public.shift_assignments;
CREATE POLICY "ShiftAsg: super_admin delete" ON public.shift_assignments
    FOR DELETE
    USING (
        tenant_id = (SELECT public.auth_tenant_id())
        AND (SELECT public.auth_user_role()) = 'super_admin'
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shift_assignments TO authenticated;
GRANT ALL ON TABLE public.shift_assignments TO service_role;

-- ------------------------------------------------------------------------------
-- 2. Expand swap status lifecycle (keep legacy pending / pending_admin)
-- ------------------------------------------------------------------------------
ALTER TABLE public.shift_swap_requests
    DROP CONSTRAINT IF EXISTS shift_swap_requests_status_check;

ALTER TABLE public.shift_swap_requests
    ADD CONSTRAINT shift_swap_requests_status_check
    CHECK (status IN (
        'pending',
        'pending_peer',
        'pending_admin',
        'declined_by_peer',
        'approved',
        'rejected'
    ));

ALTER TABLE public.shift_swap_requests
    ADD COLUMN IF NOT EXISTS peer_responded_at TIMESTAMPTZ;

-- New employee inserts start at pending_peer. Direct inserts remain possible
-- for backwards compatibility; the trigger still overwrites employee status.
CREATE OR REPLACE FUNCTION public.guard_employee_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_tenant uuid;
  v_platform boolean := false;
  v_pending text;
  v_owner_key text;
  v_requester uuid;
  v_target uuid;
  v_locked text[] := ARRAY[
    'status',
    'approval_trail',
    'reviewed_by',
    'reviewed_at',
    'approved_by',
    'approved_at',
    'rejection_reason'
  ];
  v_clear text[] := ARRAY[
    'reviewed_by',
    'reviewed_at',
    'approved_by',
    'approved_at',
    'rejection_reason'
  ];
  v_key text;
  v_row jsonb;
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin')
     OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false)
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Security violation: unauthenticated request changes are not allowed.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.role::text, u.tenant_id, COALESCE(u.is_platform_admin, false)
    INTO v_role, v_tenant, v_platform
  FROM public.users AS u
  WHERE u.id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security violation: no profile for the signed-in user.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'shift_swap_requests' THEN
    v_requester := NULLIF(to_jsonb(NEW)->>'requester_id', '')::uuid;
    v_target := NULLIF(to_jsonb(NEW)->>'target_user_id', '')::uuid;
    IF v_requester IS NULL THEN
      v_requester := auth.uid();
    END IF;
    IF v_target IS NOT NULL
       AND NOT public.shift_swap_target_in_requester_tenant(v_requester, v_target)
    THEN
      RAISE EXCEPTION 'Security violation: a shift swap target must belong to the same company as the requester.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF COALESCE(v_platform, false) OR v_role IN ('manager', 'super_admin') THEN
    RETURN NEW;
  END IF;

  v_owner_key := CASE
    WHEN TG_TABLE_NAME = 'shift_swap_requests' THEN 'requester_id'
    ELSE 'user_id'
  END;
  v_pending := CASE
    WHEN TG_TABLE_NAME = 'shift_swap_requests' THEN 'pending_peer'
    ELSE 'pending'
  END;

  v_row := to_jsonb(NEW);

  IF v_row ? 'tenant_id' AND NULLIF(v_row->>'tenant_id', '') IS NOT NULL
     AND (v_row->>'tenant_id')::uuid IS DISTINCT FROM v_tenant
  THEN
    RAISE EXCEPTION 'Security violation: requests must stay inside your company.'
      USING ERRCODE = '42501';
  END IF;

  IF v_row ? v_owner_key THEN
    IF NULLIF(v_row->>v_owner_key, '') IS NULL THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object(v_owner_key, auth.uid()));
      v_row := to_jsonb(NEW);
    ELSIF (v_row->>v_owner_key)::uuid IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Security violation: you can only submit requests for yourself.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_row ? 'status' THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object('status', v_pending));
    END IF;
    FOREACH v_key IN ARRAY v_clear LOOP
      IF to_jsonb(NEW) ? v_key THEN
        NEW := jsonb_populate_record(NEW, jsonb_build_object(v_key, NULL::text));
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;

  FOREACH v_key IN ARRAY v_locked LOOP
    IF to_jsonb(OLD) ? v_key
       AND (to_jsonb(NEW)->v_key) IS DISTINCT FROM (to_jsonb(OLD)->v_key)
    THEN
      RAISE EXCEPTION 'Security violation: only a manager or super admin can change approval fields.'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF to_jsonb(OLD) ? v_owner_key
     AND (to_jsonb(NEW)->v_owner_key) IS DISTINCT FROM (to_jsonb(OLD)->v_owner_key)
  THEN
    RAISE EXCEPTION 'Security violation: you cannot reassign this request.'
      USING ERRCODE = '42501';
  END IF;

  IF to_jsonb(OLD) ? 'tenant_id'
     AND (to_jsonb(NEW)->'tenant_id') IS DISTINCT FROM (to_jsonb(OLD)->'tenant_id')
  THEN
    RAISE EXCEPTION 'Security violation: you cannot move this request to another company.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS "SwapReqs: employees can create" ON public.shift_swap_requests;
CREATE POLICY "SwapReqs: employees can create" ON public.shift_swap_requests
  FOR INSERT
  WITH CHECK (
    requester_id = (SELECT auth.uid())
    AND tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
      OR status IN ('pending_peer', 'pending_admin', 'pending')
    )
  );

-- ------------------------------------------------------------------------------
-- 3. Tenant timezone helper (Africa/Cairo default)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_tenant_timezone(p_tenant_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_tz text;
BEGIN
    BEGIN
        EXECUTE 'SELECT NULLIF(btrim(timezone), '''') FROM public.tenants WHERE id = $1'
            INTO v_tz
            USING p_tenant_id;
    EXCEPTION
        WHEN undefined_column THEN
            v_tz := NULL;
        WHEN undefined_table THEN
            v_tz := NULL;
    END;

    IF v_tz IS NULL THEN
        RETURN 'Africa/Cairo';
    END IF;

    BEGIN
        PERFORM (now() AT TIME ZONE v_tz);
        RETURN v_tz;
    EXCEPTION WHEN OTHERS THEN
        RETURN 'Africa/Cairo';
    END;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_tenant_timezone(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_tenant_timezone(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.resolve_tenant_timezone(uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Effective shift id for a user on a date
--    date override -> users.shift_id baseline
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_effective_shift_id(
    p_user_id uuid,
    p_date date
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_shift_id uuid;
    v_tenant_id uuid;
BEGIN
    SELECT tenant_id, shift_id
      INTO v_tenant_id, v_shift_id
    FROM public.users
    WHERE id = p_user_id;

    IF v_tenant_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT sa.shift_id
      INTO v_shift_id
    FROM public.shift_assignments AS sa
    WHERE sa.tenant_id = v_tenant_id
      AND sa.user_id = p_user_id
      AND sa.assignment_date = p_date;

    IF FOUND THEN
        RETURN v_shift_id;
    END IF;

    SELECT shift_id INTO v_shift_id FROM public.users WHERE id = p_user_id;
    RETURN v_shift_id;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_effective_shift_id(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_effective_shift_id(uuid, date) FROM anon;
GRANT EXECUTE ON FUNCTION public.resolve_effective_shift_id(uuid, date) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Notification helper used by swap RPCs
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.insert_shift_notification(
    p_tenant_id uuid,
    p_user_id uuid,
    p_title text,
    p_text text,
    p_type text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_has_message boolean := false;
    v_has_body boolean := false;
BEGIN
    SELECT
        EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'message'
        ),
        EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'body'
        )
    INTO v_has_message, v_has_body;

    IF v_has_message AND v_has_body THEN
        EXECUTE
            'INSERT INTO public.notifications (tenant_id, user_id, title, message, body, type, is_read)
             VALUES ($1, $2, $3, $4, $4, $5, false)'
            USING p_tenant_id, p_user_id, p_title, p_text, p_type;
    ELSIF v_has_message THEN
        EXECUTE
            'INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read)
             VALUES ($1, $2, $3, $4, $5, false)'
            USING p_tenant_id, p_user_id, p_title, p_text, p_type;
    ELSIF v_has_body THEN
        EXECUTE
            'INSERT INTO public.notifications (tenant_id, user_id, title, body, type, is_read)
             VALUES ($1, $2, $3, $4, $5, false)'
            USING p_tenant_id, p_user_id, p_title, p_text, p_type;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_shift_notification(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_shift_notification(uuid, uuid, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.insert_shift_notification(uuid, uuid, text, text, text) TO service_role;

-- ------------------------------------------------------------------------------
-- 6. RPC: create swap request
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

-- ------------------------------------------------------------------------------
-- 7. RPC: target colleague accept / decline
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
            THEN 'Your colleague accepted the shift swap. It is now awaiting Super Admin approval. / قبل زميلك تبديل الوردية وهو الآن بانتظار اعتماد المشرف العام.'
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
-- 8. RPC: super_admin final review — writes date assignments, never users.shift_id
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
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
    END IF;

    SELECT role::text, tenant_id INTO v_role, v_tenant
    FROM public.users WHERE id = v_uid;

    IF v_tenant IS NULL OR v_role IS DISTINCT FROM 'super_admin' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only super_admin can approve or reject shift swaps.');
    END IF;

    IF p_status IS NULL OR p_status NOT IN ('approved', 'rejected') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Review status must be approved or rejected.');
    END IF;

    SELECT * INTO v_swap
    FROM public.shift_swap_requests
    WHERE id = p_swap_id
      AND tenant_id = v_tenant
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap request not found.');
    END IF;

    -- pending_admin is the 2-step path; pending / pending_peer remain reviewable
    -- so legacy rows created before this migration can still be finalized.
    IF v_swap.status NOT IN ('pending_admin', 'pending', 'pending_peer') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap request not found or already processed.');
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
            RETURN jsonb_build_object('success', false, 'error', 'Both employees must have a shift assigned on the swap date.');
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
            'applied_to', 'shift_assignments'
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

    RETURN jsonb_build_object('success', true, 'swap_id', p_swap_id, 'status', p_status);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.review_shift_swap(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.review_shift_swap(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.review_shift_swap(uuid, text) TO authenticated, service_role;

-- Keep the legacy approve RPC, but apply the date-assignment workflow.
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

-- ------------------------------------------------------------------------------
-- 9. Fix auto_close_stale_attendance: compute shift end in tenant local time
-- ------------------------------------------------------------------------------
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
    v_caller_uid      UUID := auth.uid();
    v_caller_role     TEXT;
    v_caller_tenant   UUID;
    v_target_user_id  UUID := p_user_id;
    v_target_tenant   UUID := p_tenant_id;
BEGIN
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

    WITH stale_records AS (
        SELECT
            a.id,
            a.date,
            a.check_in_time,
            public.resolve_tenant_timezone(a.tenant_id) AS tz,
            CASE
                WHEN s.end_time IS NOT NULL AND s.start_time IS NOT NULL THEN
                    CASE
                        WHEN COALESCE(s.is_split, false)
                             AND s.split_end_time_2 IS NOT NULL
                             AND s.split_start_time_2 IS NOT NULL THEN
                            CASE
                                WHEN s.split_end_time_2::time < s.split_start_time_2::time THEN
                                    ((COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date) + 1)
                                        + s.split_end_time_2::time)
                                    AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                                ELSE
                                    (COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date)
                                        + s.split_end_time_2::time)
                                    AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                            END
                        WHEN s.end_time::time < s.start_time::time THEN
                            ((COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date) + 1)
                                + s.end_time::time)
                            AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                        ELSE
                            (COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date)
                                + s.end_time::time)
                            AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                    END
                WHEN u.custom_schedule_enabled IS TRUE AND u.custom_end_time IS NOT NULL THEN
                    CASE
                        WHEN u.custom_start_time IS NOT NULL
                             AND u.custom_end_time::time < u.custom_start_time::time THEN
                            ((COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date) + 1)
                                + u.custom_end_time::time)
                            AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                        ELSE
                            (COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date)
                                + u.custom_end_time::time)
                            AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                    END
                WHEN ts.work_end_time IS NOT NULL THEN
                    (COALESCE(a.date, (a.check_in_time AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date)
                        + ts.work_end_time::time)
                    AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id)
                ELSE
                    a.check_in_time + (COALESCE(u.required_daily_hours, 8) || ' hours')::interval
            END AS resolved_check_out
        FROM public.attendance a
        LEFT JOIN public.users u ON u.id = a.user_id
        LEFT JOIN public.shift_assignments sa
            ON sa.user_id = a.user_id
           AND sa.tenant_id = a.tenant_id
           AND sa.assignment_date = a.date
        LEFT JOIN public.shifts s ON s.id = COALESCE(sa.shift_id, u.shift_id)
        LEFT JOIN public.tenant_settings ts ON ts.tenant_id = a.tenant_id
        WHERE a.check_out_time IS NULL
          AND (
              (a.date < (CURRENT_TIMESTAMP AT TIME ZONE public.resolve_tenant_timezone(a.tenant_id))::date
               AND a.check_in_time < NOW() - interval '14 hours')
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

REVOKE ALL ON FUNCTION public.auto_close_stale_attendance(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auto_close_stale_attendance(uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.auto_close_stale_attendance(uuid, uuid) TO authenticated, service_role;
