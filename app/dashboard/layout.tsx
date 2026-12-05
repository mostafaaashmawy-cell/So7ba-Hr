import React from 'react';
import { createClient } from '@/lib/supabase/server';
import AppLayout from '@/components/layout/AppLayout';
import { UserProfile } from '@/lib/types/database';

export default async function DashboardRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();

  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();

  let userProfile: UserProfile | null = null;
  const targetUserId = authUser?.id ?? null;

  if (targetUserId) {
    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', targetUserId)
      .maybeSingle();

    if (profile) {
      userProfile = profile as UserProfile;
      if (profile.tenant_id) {
        const { data: tenantData } = await supabase
          .from('tenants')
          .select('name')
          .eq('id', profile.tenant_id)
          .maybeSingle();
        if (tenantData?.name) {
          userProfile.tenant_name = tenantData.name;
        }
      }
    }
  }

  return <AppLayout user={userProfile}>{children}</AppLayout>;
}
