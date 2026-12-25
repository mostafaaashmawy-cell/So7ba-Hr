-- ==============================================================================
-- Rollback: 20261225120000_shift_assignments_swaps_and_cairo_autoclose.rollback.sql
-- Restores the pre-migration swap statuses, approve_shift_swap, auto-close, and
-- employee insert policy. Drops date-roster objects added by the migration.
-- Does NOT drop shifts, users.shift_id, or shift_swap_requests rows.
-- ==============================================================================

-- Map new lifecycle values back onto the previous constraint set.
UPDATE public.shift_swap_requests
   SET status = 'pending_admin'
 WHERE status IN ('pending_peer', 'pending');

UPDATE public.shift_swap_requests
   SET status = 'rejected'
 WHERE status = 'declined_by_peer';

ALTER TABLE public.shift_swap_requests
    DROP CONSTRAINT IF EXISTS shift_swap_requests_status_check;

ALTER TABLE public.shift_swap_requests
    ADD CONSTRAINT shift_swap_requests_status_check
    CHECK (status IN ('pending_admin', 'approved', 'rejected'));

DROP POLICY IF EXISTS "SwapReqs: employees can create" ON public.shift_swap_requests;
CREATE POLICY "SwapReqs: employees can create" ON public.shift_swap_requests
  FOR INSERT
  WITH CHECK (
    requester_id = (SELECT auth.uid())
    AND tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) IN ('manager', 'super_admin')
      OR status = 'pending_admin'
    )
  );

-- Restore the previous employee pending status for swap inserts.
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
    WHEN TG_TABLE_NAME = 'shift_swap_requests' THEN 'pending_admin'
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

-- Restore approve_shift_swap to the previous permanent users.shift_id swap.
CREATE OR REPLACE FUNCTION public.approve_shift_swap(p_swap_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor_id  UUID := auth.uid();
    v_tenant_id UUID;
    v_swap      RECORD;
BEGIN
    SELECT tenant_id INTO v_tenant_id FROM public.users WHERE id = v_actor_id;

    IF NOT EXISTS (
        SELECT 1 FROM public.users
        WHERE id = v_actor_id AND role = 'super_admin' AND tenant_id = v_tenant_id
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only super_admin can approve shift swaps.');
    END IF;

    SELECT * INTO v_swap FROM public.shift_swap_requests
    WHERE id = p_swap_id AND tenant_id = v_tenant_id AND status = 'pending_admin';

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Swap request not found or already processed.');
    END IF;

    UPDATE public.users SET shift_id = v_swap.target_shift_id   WHERE id = v_swap.requester_id;
    UPDATE public.users SET shift_id = v_swap.requester_shift_id WHERE id = v_swap.target_user_id;

    UPDATE public.shift_swap_requests
    SET status = 'approved', reviewed_by = v_actor_id, reviewed_at = now()
    WHERE id = p_swap_id;

    INSERT INTO public.system_audit_logs (tenant_id, actor_id, action_type, entity_name, entity_id, details)
    VALUES (v_tenant_id, v_actor_id, 'APPROVE_SHIFT_SWAP', 'shift_swap_requests', p_swap_id::TEXT,
            jsonb_build_object(
                'requester_id', v_swap.requester_id, 'target_user_id', v_swap.target_user_id,
                'requester_shift', v_swap.requester_shift_id, 'target_shift', v_swap.target_shift_id
            ));

    INSERT INTO public.notifications (tenant_id, user_id, title, body, type)
    VALUES
        (v_tenant_id, v_swap.requester_id,   'Shift Swap Approved', 'Your shift swap request has been approved.', 'success'),
        (v_tenant_id, v_swap.target_user_id, 'Shift Swap Approved', 'A shift swap involving you has been approved.', 'info');

    RETURN jsonb_build_object('success', true, 'swap_id', p_swap_id);

EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

-- Restore the hardened auto_close_stale_attendance body from 20261207.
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

DROP FUNCTION IF EXISTS public.request_shift_swap(uuid, date, text);
DROP FUNCTION IF EXISTS public.respond_shift_swap_peer(uuid, boolean);
DROP FUNCTION IF EXISTS public.review_shift_swap(uuid, text);
DROP FUNCTION IF EXISTS public.insert_shift_notification(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.resolve_effective_shift_id(uuid, date);
DROP FUNCTION IF EXISTS public.resolve_tenant_timezone(uuid);

DROP POLICY IF EXISTS "ShiftAsg: select scoped" ON public.shift_assignments;
DROP POLICY IF EXISTS "ShiftAsg: super_admin insert" ON public.shift_assignments;
DROP POLICY IF EXISTS "ShiftAsg: super_admin update" ON public.shift_assignments;
DROP POLICY IF EXISTS "ShiftAsg: super_admin delete" ON public.shift_assignments;
DROP TABLE IF EXISTS public.shift_assignments;
