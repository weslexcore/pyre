# AGENTS.md — apps/supabase/

Database for every app: migrations in `migrations/`, auth and API config in `config.toml`, and the magic-link email in `templates/magic_link.html`. There are no edge functions and no seed file. Merging to master applies migrations and pushes `config.toml` to production (`.github/workflows/supabase-migrations.yml`). Staging shares the production database.

## Commands

`yarn workspace @pyre/supabase <script>`:

- `start`, `stop`, `status`, `reset` — local stack
- `new <description>` — new migration stamped with the current UTC time
- `migrate`, `db:diff`, `db:push`
- `check:migrations` — new migrations are newer than master's
- `gen:types` — prints types to stdout; nothing in the repo consumes them, so do not commit the output

## Migration rules

- All database migrations go into `apps/supabase/migrations/`
- Migration files must follow naming convention: `YYYYMMDDHHmmss_description.sql`, stamped with the **current UTC time**
- **Always create migrations with `yarn workspace @pyre/supabase new <description>`**, which stamps the file with the current UTC time. If a file must be named by hand, take the timestamp from `date -u +%Y%m%d%H%M%S`. Never invent, round (e.g. `120000`), or reuse a timestamp.
- Migrations are applied to production on merge to master (`.github/workflows/supabase-migrations.yml`). Vercel holds each production deployment off its domains until that workflow's `Migrations applied` check passes on the commit (Deployment Checks on each Vercel project), so the workflow runs on every push to master. Also, `supabase db push` refuses a migration older than one already applied. If master gains a newer migration before your PR merges, rename yours to the current time (`git mv`).
- Check before pushing: `yarn workspace @pyre/supabase check:migrations` (the same check runs on every PR that touches migrations)
- PRs that touch migrations also run `supabase db push --dry-run` against production (`.github/workflows/migration-dry-run.yml`, read-only role). It fails if production would refuse the push, including when production has migrations the branch lacks (staging shares the production database)
- Always include RLS policies when creating tables
- Use lowercase SQL with comprehensive comments
- Never edit a migration that has merged to master; write a new one.

## RLS and access

- Enable RLS on every new table. One policy per operation and per role, never `for all`. Name the role (`to authenticated`).
- Gate staff data with `public.is_admin()` or `public.has_page('<page>')`. Both resolve the caller's `staff` row through `public.current_staff_id()` (by `staff.user_id`, else by the JWT email). The latest definitions are in `migrations/20261108200550_staff_auth_users.sql`.
- New tables need `grant select, insert, update, delete on public.<table> to service_role;`: the apps use the service role, and new tables do not inherit that grant.
- Dashboard access is managed on `/admin/users` in `apps/integrations`; staff sign in with Supabase Auth magic links.

## Columns that name a person

- Staff are recorded by login email. When `staff.email` changes, the `staff_email_carry_records` trigger moves every such column to the new address, finding them by name: text columns `*_by`, `actor`, `actor_email`, `author_email`, `owner_email`, `user_email`, `recipient_email`, `asker_email`, `shared_with_email`, and `text[]` columns `*emails`. Use one of these names for a new column, or extend the trigger.
- `staff.display_name` is derived from `first_name` and `last_name` by the `staff_sync_names` trigger. Write the two parts.

## SQL style

- Lowercase keywords, snake_case, plural table names, `id uuid primary key default gen_random_uuid()`.
- Open each migration with a comment header that explains why; add `comment on table`.
- Functions that must read `staff` are `security definer` with `set search_path = public`.

## Realtime

Triggers call `realtime.send` on private topics (for example `notif:<email>`). Browser clients subscribe through `apps/integrations/src/lib/client/realtime.ts`.

## Key tables

- `staff`
- Scheduling: `shifts`, `shift_slots`, `shift_assignments`, `shift_requests`, `sub_requests`, `time_off`, `schedule_proposals`, `schedule_changes`, `schedule_settings`
- Operations: `sops`, `sop_versions`, `sop_runs`, `shift_notes`, `incidents`, `water_tests`, `cold_plunges`, `inventory_*`
- Guests and email: `guest_profiles`, `guest_floor_checkins`, `journeys`, `newsletters`, `email_sends`
- Business: `partners`, `referrers`, `business_metrics_daily`, `business_metrics_weekly`, `business_costs`, `pay_settings`
- `boards`, `board_cards`, `staff_notifications`, `pyre_agent_*`, `app_settings`
- `connected_app*`: people's own AI apps, their hashed tokens, and the log of what they did. A trigger refuses deletes from `connected_apps` and `connected_app_calls`

## Testing

There are no database tests here. The integrations e2e suite replays every migration on a fresh local stack (`yarn test:e2e:integrations`, needs Docker), so run it after changing a migration.
