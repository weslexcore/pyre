// The grant an approval of a customer-email suggestion needs: the page the
// change lands on (/admin/journeys, /admin/newsletters, /admin/campaigns,
// /admin/email-templates),
// read fresh for the approving person, as that page's own routes check it.
// An admin or Suggestions-page holder without the page can review one in the
// inbox but not apply it. Server-only.

import { canViewPage } from '@/components/admin/adminTools';
import { getAccess } from '@/lib/auth/access';
import { normalizeEmail } from '@/lib/email/address';
import { EMAIL_KIND_PAGES, type EmailSuggestionKind } from '../email-kinds';

const PAGE_NAMES: Record<string, string> = {
  '/admin/journeys': 'Journeys',
  '/admin/newsletters': 'Newsletters',
  '/admin/campaigns': 'Campaigns',
  '/admin/email-templates': 'Email Templates',
};

/** Throws, in words the approver reads, unless they hold the kind's page. */
export async function assertCanApply(kind: EmailSuggestionKind, actor: string): Promise<string> {
  const email = normalizeEmail(actor);
  const access = await getAccess(email);
  const page = EMAIL_KIND_PAGES[kind];
  if (!access || !canViewPage(access, page)) {
    throw new Error(
      `Approving this needs the ${PAGE_NAMES[page] ?? page} page; ask someone who holds it, or an admin can grant it on /admin/users`
    );
  }
  return email;
}
