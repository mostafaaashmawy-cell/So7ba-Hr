-- ==============================================================================
-- Rollback: 20261226200000_phase2_expiry_alerts_onboarding_gating.rollback.sql
-- Reverses Phase 2 schema additions. Does not restore dropped objects from
-- earlier migrations and does not modify protected RPCs or PR #12 / PR #13 RLS.
-- ==============================================================================

DROP FUNCTION IF EXISTS public.list_expiry_alerts(uuid);
DROP FUNCTION IF EXISTS public.generate_expiry_alerts(uuid);
DROP FUNCTION IF EXISTS public.insert_hr_notification(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.hr_expiry_status(date, date);
DROP FUNCTION IF EXISTS public.hr_expiry_days_remaining(date, date);
DROP FUNCTION IF EXISTS public.cairo_calendar_date(timestamptz);

DROP POLICY IF EXISTS "ExpiryAlertLog: select tenant scoped" ON public.expiry_alert_log;
DROP TABLE IF EXISTS public.expiry_alert_log;

ALTER TABLE public.tenant_settings
  DROP COLUMN IF EXISTS onboarding_dismissed;

DROP INDEX IF EXISTS idx_users_residence_expiry;
DROP INDEX IF EXISTS idx_users_passport_expiry;
DROP INDEX IF EXISTS idx_users_contract_end_date;
DROP INDEX IF EXISTS idx_users_probation_end_date;
DROP INDEX IF EXISTS idx_users_id_expiry_date;

ALTER TABLE public.users
  DROP COLUMN IF EXISTS residence_expiry,
  DROP COLUMN IF EXISTS passport_expiry;

-- notifications.message is left in place: it is additive compatibility for the
-- existing in-app bell and may already have been present before this migration.
