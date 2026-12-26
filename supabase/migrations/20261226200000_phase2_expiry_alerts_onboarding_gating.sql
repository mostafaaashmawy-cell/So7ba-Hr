-- ==============================================================================
-- Migration: 20261226200000_phase2_expiry_alerts_onboarding_gating.sql
-- Phase 2 Humai HR enhancements:
--   1. Nullable residence / passport expiry dates on users
--      (contract_end_date, probation_end_date, id_expiry_date already exist)
--   2. tenant_settings.onboarding_dismissed for the guided admin checklist
--   3. expiry_alert_log for idempotent 30/14-day in-app notifications
--   4. generate_expiry_alerts() SECURITY DEFINER RPC + read-only JSON summary
--
-- Does NOT modify: add_financial_adjustment, get_attendance_summary,
-- get_leaves_summary, get_employee_info, wa_resolve_actor, request_salary_advance,
-- check_in_with_geofence, get_platform_metrics, generate_client_invitation,
-- claim_activation_token, create_tenant_and_bootstrap, handle_new_user,
-- admin_provision_employee, acknowledge_my_payslip.
--
-- Does NOT modify or weaken RLS policies from PR #12 / PR #13.
-- Does NOT hardcode Egyptian Labor Law leave numbers, tax/insurance rates,
-- or a night-shift allowance amount.
--
-- Apply only after owner review. Do NOT apply automatically to production.
-- Rollback: supabase/rollback/20261226200000_phase2_expiry_alerts_onboarding_gating.rollback.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Optional HR expiry dates (nullable, no defaults)
-- ------------------------------------------------------------------------------
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS residence_expiry DATE,
  ADD COLUMN IF NOT EXISTS passport_expiry DATE;

COMMENT ON COLUMN public.users.residence_expiry IS
  'Optional residence / iqama expiry date. NULL means not configured.';
COMMENT ON COLUMN public.users.passport_expiry IS
  'Optional passport expiry date. NULL means not configured.';
COMMENT ON COLUMN public.users.id_expiry_date IS
  'Optional national ID expiry date. NULL means not configured.';

CREATE INDEX IF NOT EXISTS idx_users_residence_expiry
  ON public.users (tenant_id, residence_expiry)
  WHERE residence_expiry IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_passport_expiry
  ON public.users (tenant_id, passport_expiry)
  WHERE passport_expiry IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_contract_end_date
  ON public.users (tenant_id, contract_end_date)
  WHERE contract_end_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_probation_end_date
  ON public.users (tenant_id, probation_end_date)
  WHERE probation_end_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_id_expiry_date
  ON public.users (tenant_id, id_expiry_date)
  WHERE id_expiry_date IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. Guided onboarding dismiss flag
-- ------------------------------------------------------------------------------
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS onboarding_dismissed BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tenant_settings.onboarding_dismissed IS
  'When true, the super_admin guided onboarding checklist stays hidden until reopened.';

-- ------------------------------------------------------------------------------
-- 3. Notifications compatibility: message column used by the in-app bell
-- ------------------------------------------------------------------------------
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS message TEXT;

-- Production `public.notifications` has `message` and no `body` column.
-- Only backfill from `body` when that legacy column actually exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'notifications'
      AND column_name = 'body'
  ) THEN
    EXECUTE 'UPDATE public.notifications SET message = body WHERE message IS NULL AND body IS NOT NULL';
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 4. Idempotent expiry alert log
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expiry_alert_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('contract', 'probation', 'national_id', 'residence', 'passport')),
  threshold_days INTEGER NOT NULL CHECK (threshold_days IN (14, 30)),
  expiry_date DATE NOT NULL,
  notification_id UUID REFERENCES public.notifications(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, recipient_id, alert_type, threshold_days, expiry_date)
);

CREATE INDEX IF NOT EXISTS idx_expiry_alert_log_tenant
  ON public.expiry_alert_log (tenant_id, created_at DESC);

ALTER TABLE public.expiry_alert_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ExpiryAlertLog: select tenant scoped" ON public.expiry_alert_log;
CREATE POLICY "ExpiryAlertLog: select tenant scoped" ON public.expiry_alert_log
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT public.auth_tenant_id())
    AND (
      (SELECT public.auth_user_role()) = 'super_admin'
      OR recipient_id = (SELECT auth.uid())
      OR (
        (SELECT public.auth_user_role()) = 'manager'
        AND public.is_direct_report(user_id)
      )
    )
  );

REVOKE ALL ON TABLE public.expiry_alert_log FROM PUBLIC;
REVOKE ALL ON TABLE public.expiry_alert_log FROM anon;
GRANT SELECT ON TABLE public.expiry_alert_log TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Cairo calendar helpers (pure, immutable)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cairo_calendar_date(p_at timestamptz DEFAULT now())
RETURNS date
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT (timezone('Africa/Cairo', COALESCE(p_at, now())))::date;
$$;

CREATE OR REPLACE FUNCTION public.hr_expiry_days_remaining(p_expiry date, p_today date DEFAULT public.cairo_calendar_date())
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_expiry IS NULL OR p_today IS NULL THEN NULL
    ELSE (p_expiry - p_today)
  END;
$$;

CREATE OR REPLACE FUNCTION public.hr_expiry_status(p_expiry date, p_today date DEFAULT public.cairo_calendar_date())
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_expiry IS NULL THEN NULL
    WHEN (p_expiry - p_today) < 0 THEN 'expired'
    WHEN (p_expiry - p_today) <= 14 THEN 'critical_14d'
    WHEN (p_expiry - p_today) <= 30 THEN 'warning_30d'
    ELSE 'ok'
  END;
$$;

-- ------------------------------------------------------------------------------
-- 6. Internal notification writer (message and/or body)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.insert_hr_notification(
  p_tenant_id uuid,
  p_user_id uuid,
  p_title text,
  p_text text,
  p_type text DEFAULT 'warning'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_has_message boolean;
  v_has_body boolean;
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
       VALUES ($1, $2, $3, $4, $4, $5, false)
       RETURNING id'
      INTO v_id
      USING p_tenant_id, p_user_id, p_title, p_text, COALESCE(p_type, 'warning');
  ELSIF v_has_message THEN
    EXECUTE
      'INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read)
       VALUES ($1, $2, $3, $4, $5, false)
       RETURNING id'
      INTO v_id
      USING p_tenant_id, p_user_id, p_title, p_text, COALESCE(p_type, 'warning');
  ELSE
    EXECUTE
      'INSERT INTO public.notifications (tenant_id, user_id, title, body, type, is_read)
       VALUES ($1, $2, $3, $4, $5, false)
       RETURNING id'
      INTO v_id
      USING p_tenant_id, p_user_id, p_title, p_text, COALESCE(p_type, 'warning');
  END IF;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_hr_notification(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_hr_notification(uuid, uuid, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.insert_hr_notification(uuid, uuid, text, text, text) TO service_role;

-- ------------------------------------------------------------------------------
-- 7. generate_expiry_alerts: idempotent notifications + JSON summary
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_expiry_alerts(p_tenant_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_caller_tenant uuid;
  v_tenant uuid;
  v_today date := public.cairo_calendar_date();
  v_generated integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_counts jsonb;
  rec record;
  v_threshold integer;
  v_recipient uuid;
  v_existing uuid;
  v_notif_id uuid;
  v_title text;
  v_text text;
  v_type_ar text;
  v_type_en text;
BEGIN
  IF v_uid IS NULL AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT u.role::text, u.tenant_id
      INTO v_role, v_caller_tenant
    FROM public.users u
    WHERE u.id = v_uid;

    IF v_caller_tenant IS NULL THEN
      RAISE EXCEPTION 'Caller is not assigned to a tenant'
        USING ERRCODE = '42501';
    END IF;

    IF v_role NOT IN ('super_admin', 'manager') THEN
      RAISE EXCEPTION 'Only super_admin or manager can generate expiry alerts'
        USING ERRCODE = '42501';
    END IF;

    v_tenant := COALESCE(p_tenant_id, v_caller_tenant);
    IF v_tenant IS DISTINCT FROM v_caller_tenant THEN
      RAISE EXCEPTION 'Cannot generate expiry alerts for another tenant'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    v_tenant := p_tenant_id;
    IF v_tenant IS NULL THEN
      RAISE EXCEPTION 'p_tenant_id is required for service_role'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  FOR rec IN
    SELECT *
    FROM (
      SELECT
        u.id AS user_id,
        u.full_name,
        u.manager_id,
        'contract'::text AS alert_type,
        u.contract_end_date AS expiry_date
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.contract_end_date IS NOT NULL
        AND (
          v_uid IS NULL
          OR v_role = 'super_admin'
          OR u.manager_id = v_uid
          OR u.id = v_uid
        )
      UNION ALL
      SELECT u.id, u.full_name, u.manager_id, 'probation', u.probation_end_date
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.probation_end_date IS NOT NULL
        AND (
          v_uid IS NULL
          OR v_role = 'super_admin'
          OR u.manager_id = v_uid
          OR u.id = v_uid
        )
      UNION ALL
      SELECT u.id, u.full_name, u.manager_id, 'national_id', u.id_expiry_date
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.id_expiry_date IS NOT NULL
        AND (
          v_uid IS NULL
          OR v_role = 'super_admin'
          OR u.manager_id = v_uid
          OR u.id = v_uid
        )
      UNION ALL
      SELECT u.id, u.full_name, u.manager_id, 'residence', u.residence_expiry
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.residence_expiry IS NOT NULL
        AND (
          v_uid IS NULL
          OR v_role = 'super_admin'
          OR u.manager_id = v_uid
          OR u.id = v_uid
        )
      UNION ALL
      SELECT u.id, u.full_name, u.manager_id, 'passport', u.passport_expiry
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.passport_expiry IS NOT NULL
        AND (
          v_uid IS NULL
          OR v_role = 'super_admin'
          OR u.manager_id = v_uid
          OR u.id = v_uid
        )
    ) expiries
  LOOP
    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'user_id', rec.user_id,
        'full_name', rec.full_name,
        'manager_id', rec.manager_id,
        'alert_type', rec.alert_type,
        'expiry_date', rec.expiry_date,
        'days_remaining', public.hr_expiry_days_remaining(rec.expiry_date, v_today),
        'status', public.hr_expiry_status(rec.expiry_date, v_today)
      )
    );

    -- Notify only at 30-day and 14-day windows (not after expiry).
    IF rec.expiry_date < v_today OR rec.expiry_date > (v_today + 30) THEN
      CONTINUE;
    END IF;

    v_type_en := CASE rec.alert_type
      WHEN 'contract' THEN 'Contract'
      WHEN 'probation' THEN 'Probation'
      WHEN 'national_id' THEN 'National ID'
      WHEN 'residence' THEN 'Residence'
      ELSE 'Passport'
    END;
    v_type_ar := CASE rec.alert_type
      WHEN 'contract' THEN 'التعاقد'
      WHEN 'probation' THEN 'فترة التجربة'
      WHEN 'national_id' THEN 'الرقم القومي'
      WHEN 'residence' THEN 'الإقامة'
      ELSE 'جواز السفر'
    END;

    FOREACH v_threshold IN ARRAY ARRAY[30, 14]
    LOOP
      IF rec.expiry_date > (v_today + v_threshold) THEN
        CONTINUE;
      END IF;

      FOR v_recipient IN
        SELECT DISTINCT recipient_id
        FROM (
          SELECT admin_user.id AS recipient_id
          FROM public.users admin_user
          WHERE admin_user.tenant_id = v_tenant
            AND admin_user.role = 'super_admin'
          UNION
          SELECT rec.manager_id
          WHERE rec.manager_id IS NOT NULL
        ) recipients
        WHERE recipient_id IS NOT NULL
      LOOP
        SELECT l.id
          INTO v_existing
        FROM public.expiry_alert_log l
        WHERE l.user_id = rec.user_id
          AND l.recipient_id = v_recipient
          AND l.alert_type = rec.alert_type
          AND l.threshold_days = v_threshold
          AND l.expiry_date = rec.expiry_date
        LIMIT 1;

        IF v_existing IS NOT NULL THEN
          CONTINUE;
        END IF;

        v_title := format('تنبيه انتهاء %s / %s expiry alert', v_type_ar, v_type_en);
        v_text := format(
          '%s — %s ينتهي خلال %s يوماً (%s). / %s for %s expires in %s days (%s).',
          v_type_ar,
          COALESCE(rec.full_name, ''),
          (rec.expiry_date - v_today),
          rec.expiry_date,
          v_type_en,
          COALESCE(rec.full_name, ''),
          (rec.expiry_date - v_today),
          rec.expiry_date
        );

        v_notif_id := public.insert_hr_notification(
          v_tenant,
          v_recipient,
          v_title,
          v_text,
          CASE WHEN v_threshold = 14 THEN 'warning' ELSE 'info' END
        );

        INSERT INTO public.expiry_alert_log (
          tenant_id, user_id, recipient_id, alert_type, threshold_days, expiry_date, notification_id
        ) VALUES (
          v_tenant, rec.user_id, v_recipient, rec.alert_type, v_threshold, rec.expiry_date, v_notif_id
        )
        ON CONFLICT (user_id, recipient_id, alert_type, threshold_days, expiry_date) DO NOTHING;

        v_generated := v_generated + 1;
      END LOOP;
    END LOOP;
  END LOOP;

  SELECT jsonb_build_object(
    'expired', COUNT(*) FILTER (WHERE item->>'status' = 'expired'),
    'critical_14d', COUNT(*) FILTER (WHERE item->>'status' = 'critical_14d'),
    'warning_30d', COUNT(*) FILTER (WHERE item->>'status' = 'warning_30d'),
    'ok', COUNT(*) FILTER (WHERE item->>'status' = 'ok')
  )
  INTO v_counts
  FROM jsonb_array_elements(v_items) AS item;

  RETURN jsonb_build_object(
    'tenant_id', v_tenant,
    'as_of', v_today,
    'timezone', 'Africa/Cairo',
    'generated_notifications', v_generated,
    'counts', COALESCE(v_counts, jsonb_build_object('expired', 0, 'critical_14d', 0, 'warning_30d', 0, 'ok', 0)),
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.generate_expiry_alerts(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.generate_expiry_alerts(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.generate_expiry_alerts(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_expiry_alerts(p_tenant_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_caller_tenant uuid;
  v_tenant uuid;
  v_today date := public.cairo_calendar_date();
  v_items jsonb := '[]'::jsonb;
  v_counts jsonb;
BEGIN
  IF v_uid IS NULL AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT u.role::text, u.tenant_id
      INTO v_role, v_caller_tenant
    FROM public.users u
    WHERE u.id = v_uid;

    IF v_role NOT IN ('super_admin', 'manager') OR v_caller_tenant IS NULL THEN
      RAISE EXCEPTION 'Only super_admin or manager can list expiry alerts'
        USING ERRCODE = '42501';
    END IF;

    v_tenant := COALESCE(p_tenant_id, v_caller_tenant);
    IF v_tenant IS DISTINCT FROM v_caller_tenant THEN
      RAISE EXCEPTION 'Cannot list expiry alerts for another tenant'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    v_tenant := p_tenant_id;
    IF v_tenant IS NULL THEN
      RAISE EXCEPTION 'p_tenant_id is required for service_role'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(item ORDER BY item->>'expiry_date', item->>'full_name'), '[]'::jsonb)
    INTO v_items
  FROM (
    SELECT jsonb_build_object(
      'user_id', u.id,
      'full_name', u.full_name,
      'manager_id', u.manager_id,
      'alert_type', src.alert_type,
      'expiry_date', src.expiry_date,
      'days_remaining', public.hr_expiry_days_remaining(src.expiry_date, v_today),
      'status', public.hr_expiry_status(src.expiry_date, v_today)
    ) AS item
    FROM public.users u
    CROSS JOIN LATERAL (
      VALUES
        ('contract'::text, u.contract_end_date),
        ('probation'::text, u.probation_end_date),
        ('national_id'::text, u.id_expiry_date),
        ('residence'::text, u.residence_expiry),
        ('passport'::text, u.passport_expiry)
    ) AS src(alert_type, expiry_date)
    WHERE u.tenant_id = v_tenant
      AND src.expiry_date IS NOT NULL
      AND (
        v_role = 'super_admin'
        OR v_uid IS NULL
        OR u.manager_id = v_uid
        OR u.id = v_uid
      )
  ) listed;

  SELECT jsonb_build_object(
    'expired', COUNT(*) FILTER (WHERE item->>'status' = 'expired'),
    'critical_14d', COUNT(*) FILTER (WHERE item->>'status' = 'critical_14d'),
    'warning_30d', COUNT(*) FILTER (WHERE item->>'status' = 'warning_30d'),
    'ok', COUNT(*) FILTER (WHERE item->>'status' = 'ok')
  )
  INTO v_counts
  FROM jsonb_array_elements(v_items) AS item;

  RETURN jsonb_build_object(
    'tenant_id', v_tenant,
    'as_of', v_today,
    'timezone', 'Africa/Cairo',
    'counts', COALESCE(v_counts, jsonb_build_object('expired', 0, 'critical_14d', 0, 'warning_30d', 0, 'ok', 0)),
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.list_expiry_alerts(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_expiry_alerts(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_expiry_alerts(uuid) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cairo_calendar_date(timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hr_expiry_days_remaining(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hr_expiry_status(date, date) TO authenticated, service_role;
