// Admin page gate. Redirects have to happen before the page starts streaming,
// which a layout component can't do — so unauthenticated visitors to /admin/*
// pages are bounced to the login page here, and the validated user plus their
// dashboard access (staff table lookup) are handed to AdminLayout via
// locals. /api/admin/* routes are NOT covered (different path prefix): each
// one re-checks the session via requireAdmin/requirePage and returns JSON
// 401/403 instead of redirecting.

import { defineMiddleware } from 'astro/middleware';
import { getSessionAccess } from '@/lib/auth/access';
import { validateSession } from '@/lib/auth/session';

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const isAdminPage = pathname === '/admin' || pathname.startsWith('/admin/');
  if (!isAdminPage) return next();

  const { session } = await validateSession(context.cookies);
  if (!session.isAuthenticated || !session.user) {
    // The login page sends them back here once they have signed in, query and
    // all: an app asking to connect (/admin/ask/connect) says which in it.
    const params = new URLSearchParams({ returnUrl: `${pathname}${context.url.search}` });
    return context.redirect(`/?${params.toString()}`, 302);
  }

  const { access, email } = await getSessionAccess(session.user);
  context.locals.adminUser = { ...session.user, email };
  context.locals.adminAccess = access;
  return next();
});
