-- ==============================================================================
-- Rollback: 20261216130000_users_self_insert_guard.rollback.sql
-- Restores pre-migration INSERT grant/policy and DELETE policy on public.users.
-- ==============================================================================

GRANT INSERT ON TABLE public.users TO authenticated;

DROP POLICY IF EXISTS "Users: insert self on signup" ON public.users;
CREATE POLICY "Users: insert self on signup" ON public.users
    FOR INSERT
    WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users: delete by super_admin only" ON public.users;
CREATE POLICY "Users: delete by super_admin only" ON public.users
    FOR DELETE
    USING (
        tenant_id = public.auth_tenant_id()
        AND public.auth_user_role() = 'super_admin'
    );
