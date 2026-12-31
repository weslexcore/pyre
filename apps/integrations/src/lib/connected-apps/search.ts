// search_knowledge_base for connected apps: the knowledge_search SQL function
// Pyre Agent searches with, which applies the person's access itself from the
// parameters given. Incidents are left out: connected apps do not get them.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import type { DashboardAccess } from '@/lib/auth/access';
import { getSopRole } from '@/lib/sops/role';

interface SearchRow {
  source: 'sop' | 'shift_note' | 'incident' | 'water_test';
  ref: string;
  title: string;
  category: string;
  snippet: string | null;
  happened_on: string | null;
}

const HREFS: Partial<Record<SearchRow['source'], (ref: string) => string>> = {
  sop: (ref) => `/admin/sops/${ref}`,
  shift_note: (ref) => `${SHIFT_NOTES_HREF}#note-${ref}`,
  water_test: () => '/admin/water',
};

export async function searchKnowledge(
  db: SupabaseClient,
  email: string,
  access: DashboardAccess,
  input: { query: string; limit?: number }
): Promise<Record<string, unknown>> {
  const limit = input.limit ?? 8;
  const role = await getSopRole(email, access);
  const readsSops = canViewPage(access, '/admin/sops');
  const run = async (query: string): Promise<SearchRow[]> => {
    const { data, error } = await db.rpc('knowledge_search', {
      p_query: query,
      p_role: role,
      p_email: email,
      p_shift_notes: canViewPage(access, SHIFT_NOTES_HREF)
        ? access.isAdmin
          ? 'all'
          : 'mine'
        : null,
      p_incidents: null,
      p_water: canViewPage(access, '/admin/water'),
      p_limit: limit,
    });
    if (error) throw new Error(error.message);
    return ((data ?? []) as SearchRow[]).filter((row) => row.source !== 'sop' || readsSops);
  };

  let rows = await run(input.query);
  // A long question rarely has every word in one document: then any of them.
  const words = input.query.split(/\s+/).filter((w) => w.length >= 3 && !/["()]/.test(w));
  if (rows.length === 0 && words.length > 1) rows = await run(words.join(' or '));

  return {
    count: rows.length,
    results: rows.map((row) => ({
      source: row.source,
      ref: row.ref,
      title: row.title,
      category: row.category,
      url: HREFS[row.source]?.(row.ref) ?? null,
      snippet: (row.snippet ?? '').replace(/\s+/g, ' ').trim(),
      date: row.happened_on,
    })),
  };
}
