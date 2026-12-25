-- ==============================================================================
-- Migration: 20261216130000_users_self_insert_guard.sql
-- Purpose (Security Fix — Close public.users self-INSERT & self-DELETE):
--   1. Drop the overly permissive `"Users: insert self on signup"` RLS policy
--      (which allowed any authenticated user without a public.users row to
--      self-insert with role='super_admin' and any tenant_id) and revoke direct
--      INSERT on public.users from PUBLIC, anon, and authenticated.
--      All legitimate user creation runs through SECURITY DEFINER functions
--      (handle_new_user, claim_activation_token, create_tenant_and_bootstrap,
--      admin_provision_employee) or service_role/postgres, none of which are
--      affected.
--   2. Tighten `"Users: delete by super_admin only"` so no user can delete
--      their own public.users row (blocking the delete-self-then-reinsert path)
--      and tenant super_admins cannot delete platform admins, while preserving
--      a tenant super_admin's ability to delete other employees in their own
--      tenant.
--
-- IMPORTANT:
--   - Fully idempotent, additive, and reversible.
--   - Do NOT modify handle_new_user, claim_activation_token,
--     create_tenant_and_bootstrap, or any n8n / revoked RPCs.
--   - Rollback: supabase/rollback/20261216130000_users_self_insert_guard.rollback.sql
--   - Proof test: supabase/tests/users_self_insert_guard.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Remove direct INSERT access to public.users for authenticated & anon
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users: insert self on signup" ON public.users;
DROP POLICY IF EXISTS "Users Insert Policy (Self or Super Admin)" ON public.users;
DROP POLICY IF EXISTS "users_insert" ON public.users;

REVOKE INSERT ON TABLE public.users FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 2. Block self-DELETE on public.users while keeping tenant admin delete of
--    other non-platform employees in the same tenant
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users: delete by super_admin only" ON public.users;

CREATE POLICY "Users: delete by super_admin only" ON public.users
    FOR DELETE
    TO authenticated
    USING (
        id <> auth.uid()
        AND (
            (
                tenant_id = (SELECT public.auth_tenant_id())
                AND (SELECT public.auth_user_role()) = 'super_admin'
                AND COALESCE(is_platform_admin, false) = false
            )
            OR (SELECT public.is_current_platform_admin())
        )
    );
