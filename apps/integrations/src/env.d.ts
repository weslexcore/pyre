/// <reference types="astro/client" />

interface ImportMetaEnv {
  // Momence webhook verification
  readonly MOMENCE_WEBHOOK_SECRET?: string;
  readonly MOMENCE_WEBHOOK_SIGNING_SECRET?: string;
  readonly MOMENCE_BACKFILL_SECRET?: string;
  // Momence host API auth (password / refresh grant)
  readonly MOMENCE_HOST_EMAIL?: string;
  readonly MOMENCE_HOST_PASSWORD?: string;
  readonly MOMENCE_OAUTH_CLIENT_ID?: string;
  readonly MOMENCE_OAUTH_CLIENT_SECRET?: string;
  // Momence API base URLs (v1 and v2). Unset in deployments; the E2E suite
  // points them at its mock server.
  readonly MOMENCE_API_BASE?: string;
  readonly MOMENCE_API_V2_BASE?: string;
  // Momence v1 Events API (session-type resolution + the special-event
  // conflict check)
  readonly MOMENCE_HOST_ID?: string;
  readonly MOMENCE_API_TOKEN?: string;
  // Stripe, read-only, for Pyre Agent's financial reporting (a restricted key)
  readonly STRIPE_REPORTING_KEY?: string;
  readonly STRIPE_API_BASE?: string;
  // Mailchimp
  readonly MAILCHIMP_API_KEY?: string;
  readonly MAILCHIMP_AUDIENCE_ID?: string;
  /** Replaces the Mailchimp datacenter URL (E2E mock server). */
  readonly MAILCHIMP_API_BASE?: string;
  // Upstash Redis (shared with landing-page admin dashboard)
  readonly KV_REST_API_URL?: string;
  readonly KV_REST_API_TOKEN?: string;
  // PostHog server-side event capture
  readonly POSTHOG_API_KEY?: string;
  readonly POSTHOG_HOST?: string;
  // PostHog HogQL querying for the campaign-performance admin tool (personal
  // API key with Query Read scope + numeric project id — the phc_ capture
  // token cannot run queries)
  readonly POSTHOG_PERSONAL_API_KEY?: string;
  readonly POSTHOG_PROJECT_ID?: string;
  // Resend transactional + marketing email
  readonly RESEND_API_KEY?: string;
  readonly RESEND_FROM?: string;
  // Optional sender for the newsletter (e.g. a news. subdomain, so bulk mail
  // can't hurt booking-confirmation deliverability); RESEND_FROM otherwise.
  readonly NEWSLETTER_FROM?: string;
  // Mailing-list sign-up: shared secret the landing page sends on /api/mailing-list/subscribe
  readonly MAILING_LIST_API_SECRET?: string;
  // Resend webhook (svix) signing secret
  readonly RESEND_WEBHOOK_SECRET?: string;
  // Pyre Agent's own mailbox (lib/pyre-agent/mailbox): the address it sends
  // from and receives at (a subdomain whose MX points at Resend Inbound), the
  // name it sends as, the svix secret of the Resend webhook endpoint that
  // delivers email.received, and the mail servers whose Authentication-Results
  // are trusted to vouch for a sender (comma-separated authserv-ids). Without
  // the address the agent sends from RESEND_FROM and receives nothing.
  readonly AGENT_EMAIL_ADDRESS?: string;
  readonly AGENT_EMAIL_NAME?: string;
  readonly RESEND_INBOUND_WEBHOOK_SECRET?: string;
  readonly AGENT_EMAIL_AUTHSERV_IDS?: string;
  // Web Push (VAPID) for dashboard push notifications (lib/notifications/push).
  // Generate a pair with `npx web-push generate-vapid-keys`; without both
  // keys push is off. VAPID_SUBJECT is a mailto: or https: contact, the app
  // origin by default.
  readonly VAPID_PUBLIC_KEY?: string;
  readonly VAPID_PRIVATE_KEY?: string;
  readonly VAPID_SUBJECT?: string;
  // Mailchimp audience webhook shared secret (query param)
  readonly MAILCHIMP_WEBHOOK_SECRET?: string;
  // Mailchimp webhook signing secret (X-Mailchimp-Signature HMAC verification)
  readonly MAILCHIMP_WEBHOOK_SIGNING_SECRET?: string;
  // Supabase durable engine state (journeys, send log, suppressions) — server-only.
  // SUPABASE_SECRET_KEY is the current sb_secret_* key; SERVICE_ROLE_KEY is the
  // legacy JWT fallback, kept until removed from all environments.
  readonly SUPABASE_URL?: string;
  readonly SUPABASE_SECRET_KEY?: string;
  readonly SUPABASE_SERVICE_ROLE_KEY?: string;
  // Supabase Auth (staff sign-in, lib/supabase/server) and the browser's
  // Realtime client: the sb_publishable_* key (SUPABASE_ANON_KEY is the
  // legacy JWT equivalent, used when the newer key is unset). Meant to ship
  // to browsers — RLS is what it can see through — but handed over by
  // /api/auth/realtime-token rather than inlined, so no PUBLIC_ twin.
  readonly SUPABASE_PUBLISHABLE_KEY?: string;
  readonly SUPABASE_ANON_KEY?: string;
  // Bootstrap admin allowlist (comma-separated emails). Access is managed in
  // the staff table via /admin/users; this env var only applies
  // while that table has no admin row (or Supabase is unreachable).
  readonly ADMIN_EMAILS?: string;
  // Bootstrap staff allowlist — same fallback-only contract as ADMIN_EMAILS
  // (grants the schedule + water pages)
  readonly STAFF_EMAILS?: string;
  // Cron auth (QStash schedule forwards "Authorization: Bearer ${CRON_SECRET}")
  readonly CRON_SECRET?: string;
  // QStash publish token. Queues shift-note classification to
  // /api/classify/run with retries (lib/classify/dispatch.ts; unset = it runs
  // best-effort in the saving request's background).
  readonly QSTASH_TOKEN?: string;
  // Set by Vercel when Protection Bypass for Automation is enabled; forwarded
  // on QStash classify jobs so they get past Deployment Protection on previews.
  readonly VERCEL_AUTOMATION_BYPASS_SECRET?: string;
  // HMAC secret for signed unsubscribe links (defaults to CRON_SECRET if unset)
  readonly UNSUBSCRIBE_SECRET?: string;
  // Partner verification: shared secret the landing page sends on /api/partner/request
  readonly PARTNER_API_SECRET?: string;
  // HMAC secret for signed confirm/deny links (defaults to CRON_SECRET if unset)
  readonly PARTNER_LINK_SECRET?: string;
  // HMAC secret for signed sub-claim links (defaults to CRON_SECRET if unset)
  readonly SCHEDULE_LINK_SECRET?: string;
  // Per-partner contact addresses for confirm/deny + quarterly reconciliation
  readonly PARTNER_BFT_CONTACT_EMAIL?: string;
  // Pyre staff address CC'd on all partner-facing verification email
  readonly PARTNER_CC_EMAIL?: string;
  // Momence membership ids that count as the intro offer (comma-separated)
  readonly MOMENCE_INTRO_OFFER_MEMBERSHIP_IDS?: string;
  // Speed up journey delays for whitelist testing (hours -> minutes)
  readonly JOURNEY_FAST_MODE?: string;
  // Addresses that receive ALL emails, including templates not yet live
  readonly EMAIL_DEV_WHITELIST?: string;
  // Allowlist of templates that send for real: comma-separated exact keys
  // and/or prefix globs (e.g. "partner-*"); "*" = all live. Unlisted templates
  // deliver only to EMAIL_DEV_WHITELIST addresses; unset = everything gated.
  readonly EMAIL_LIVE_TEMPLATES?: string;
  // Public base URL of the landing site (e.g. https://pyresauna.com). Used for
  // links in emails, and by the admin tools for short-link origins, event
  // links, and the blog-posts/events feeds.
  readonly PUBLIC_SITE_URL?: string;
  // Base URL for hosted email images (defaults to this app's production deployment)
  readonly PUBLIC_EMAIL_ASSET_BASE?: string;
  // pyre-agents (Eve): deployment URL + the bearer the agent's channel auth
  // expects on POST /eve/v1/session.
  readonly AGENTS_BASE_URL?: string;
  readonly EVE_CHANNEL_SECRET?: string;
  // pyre-agents' Protection Bypass for Automation secret — required only when
  // AGENTS_BASE_URL is a protected (preview/staging) deployment, which 401s at
  // the edge before EVE_CHANNEL_SECRET is checked.
  readonly AGENTS_PROTECTION_BYPASS?: string;
  // 'on' lets a shift note's classification start a suggestion run on its own
  // (lib/suggestions/trigger.ts) when it finds an action or an update; unset,
  // suggestions come only from a note's AI button. Now a setting on
  // /admin/settings; this is only its fallback.
  readonly SUGGESTIONS_AUTO?: string;
  // AI Gateway key for Jev (lib/jev.ts). Local dev only: deployed, the
  // Gateway authenticates with Vercel OIDC.
  readonly AI_GATEWAY_API_KEY?: string;
  // Vercel system env: the git branch a deployment was built from. 'staging'
  // switches the favicon to brand sage (components/Favicon.astro).
  readonly VERCEL_GIT_COMMIT_REF?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare namespace App {
  interface Locals {
    // Set by src/middleware.ts for /admin/* pages: the signed-in user (not
    // yet access-checked — AdminLayout enforces adminAccess).
    adminUser?: import('./lib/auth/types').SessionUser;
    // Their dashboard access (null = no dashboard access at all).
    adminAccess?: import('./lib/auth/access').DashboardAccess | null;
    // Per-request memo: the user's ordered pinned tool hrefs, set by pages
    // that already fetched them (the /admin index) so AdminLayout doesn't
    // query admin_tool_pins twice in one render.
    toolPins?: string[];
  }
}
