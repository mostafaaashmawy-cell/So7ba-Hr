-- ==============================================================================
-- Rollback for: 20261214120000_advances_review_manager.sql (PR B)
--
-- Drops `public.review_advance(uuid, text, text)`.
-- Note: Per non-destructive rollback policy (never drop columns on existing
-- business tables), the nullable `reviewed_by`, `reviewed_at`, and
-- `rejection_reason` columns on `public.advances` remain intact and inert.
-- Remember to revert PR B's UI changes first so `/dashboard/payroll` and
-- `/dashboard/manager` no longer call `review_advance`.
-- ==============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.review_advance(uuid,text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.review_advance(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
    DROP FUNCTION public.review_advance(uuid, text, text);
  END IF;
END $$;

COMMIT;
