import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Safe coworker fields from public.list_tenant_directory().
 * Salary, bank details, national id, and document URLs are not included.
 * public.users has no avatar column.
 */
export interface TenantDirectoryEntry {
  id: string;
  full_name: string;
  full_name_ar: string | null;
  full_name_en: string | null;
  job_title: string | null;
  role: string;
  department_id: string | null;
  department_name: string | null;
  manager_id: string | null;
  shift_id: string | null;
}

export async function listTenantDirectory(
  supabase: SupabaseClient
): Promise<TenantDirectoryEntry[]> {
  const { data, error } = await supabase.rpc('list_tenant_directory');
  if (error) throw error;
  return (data ?? []) as TenantDirectoryEntry[];
}

export function directoryById(
  entries: TenantDirectoryEntry[]
): Map<string, TenantDirectoryEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}
