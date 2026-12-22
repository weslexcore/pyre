// The Subscribers and Segments views of Emails: who is on the mailing list and
// who left, segments of it, and a newsletter sent to a segment
// reaching those people and nobody else.

import type { Page, TestInfo } from '@playwright/test';
import { clickAndHydrate, DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SECRETS } from './env';
import { momence, sessionAround } from './momence';
import { ADMIN, EVERY_PAGE, NEWSLETTER_EDITOR } from './roles';
import { takeTurn } from './take-turns';
import { expect, open, test } from './test';
import { expectUnsubscribeMirrored, type SentEmail, upstreamRequests } from './upstream';

const API = '/api/admin/subscribers';
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** For someone whose emails a test counts: newsletters other tests send don't reach this list. */
const NO_NEWSLETTERS = { lists: ['volunteer'] };

/** A sign-up source only this test uses, so a segment by source holds only its people. */
const ownSource = () => `e2e-${crypto.randomUUID().slice(0, 12)}`;

async function subscribe(db: SupabaseClient, rows: Record<string, unknown>[]): Promise<string[]> {
  const { data } = await db
    .from('newsletter_subscribers')
    .insert(rows)
    .select('id, email')
    .throwOnError();
  const ids = new Map((data ?? []).map((row) => [row.email, row.id as string]));
  return rows.map((row) => ids.get(row.email) as string);
}

/** Segments this test made. The app stops at a set number, so they don't stay. */
let segments: string[] = [];
function segmentName(testInfo: TestInfo, label: string): string {
  const name = uniqueTag(testInfo, label).slice(0, 60);
  segments.push(name);
  return name;
}

/** Who the table shows: everyone, or those who stand one way. */
async function show(page: Page, who: string) {
  await page.getByRole('button', { name: /^Filter: / }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${who}`) }).click();
}

async function draft(db: SupabaseClient, subject: string, extra: Record<string, unknown> = {}) {
  const campaign = `newsletter-e2e-segment-${crypto.randomUUID().slice(0, 8)}`;
  const { data } = await db
    .from('newsletters')
    .insert({
      campaign,
      content: {
        type: 'blocks',
        subject,
        preview: '',
        background: 'clouds',
        blocks: [{ type: 'paragraph', text: 'Only for some of you.' }],
      },
      ...extra,
    })
    .select('id')
    .single()
    .throwOnError();
  return { id: (data as { id: string }).id, campaign };
}

test.describe('subscribers', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test.afterEach(async ({ db }) => {
    const made = segments;
    segments = [];
    if (made.length === 0) return;
    const { data } = await db
      .from('newsletter_segments')
      .select('id')
      .in('name', made)
      .throwOnError();
    const ids = (data ?? []).map((row) => row.id);
    await db.from('newsletters').delete().in('segment_id', ids).throwOnError();
    await db.from('newsletter_segments').delete().in('id', ids).throwOnError();
  });

  test('a segment is made on the page, and a newsletter to it reaches only its people', async ({
    page,
    db,
  }, testInfo) => {
    const source = ownSource();
    const matching = uniqueEmail(testInfo, 'matching');
    const optedOut = uniqueEmail(testInfo, 'opted-out');
    const ticked = uniqueEmail(testInfo, 'ticked');
    const outsider = uniqueEmail(testInfo, 'outsider');
    await subscribe(db, [
      { email: matching, first_name: 'Mia', source },
      { email: optedOut, source },
      { email: ticked, source: 'e2e' },
      { email: outsider, source: 'e2e' },
    ]);
    await db
      .from('email_suppressions')
      .insert({ email: optedOut, reason: 'unsubscribe', source: 'e2e' })
      .throwOnError();
    const name = segmentName(testInfo, 'Seg');
    const subject = uniqueTag(testInfo, 'E2E to a segment');
    const issue = await draft(db, subject);

    // One tool, a view for each part.
    await open(page, '/admin/emails');
    await expect(page).toHaveURL(/\/admin\/newsletters$/);
    await expect(page.getByRole('link', { name: 'Journeys', exact: true })).toBeVisible();
    await clickAndHydrate(page.getByRole('link', { name: 'Templates', exact: true }));
    await expect(page).toHaveURL(/\/admin\/email-templates$/);
    await expect(page.getByRole('button', { name: 'New template' })).toBeVisible();
    await clickAndHydrate(page.getByRole('link', { name: 'Subscribers', exact: true }));
    await expect(page).toHaveURL(/\/admin\/subscribers$/);

    // Who left, and who didn't.
    const people = page.getByRole('table', { name: 'People' });
    const rows = people.getByRole('row').filter({ has: page.getByRole('checkbox') });
    const search = page.getByLabel('Search people');
    await search.fill(optedOut);
    await expect(people.getByText('Nobody matches.')).toBeVisible();
    await show(page, 'Unsubscribed');
    await expect(rows.filter({ hasText: optedOut })).toBeVisible();

    // The segment: everyone from one source, and one person ticked by hand.
    await show(page, 'Subscribed');
    await search.fill(ticked);
    await page.getByLabel(`Tick ${ticked}`).check();
    await page.getByRole('button', { name: 'New segment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New segment' });
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByText('Joined through', { exact: true }).click();
    await dialog.getByLabel(source.replace(/-/g, ' ')).check();
    await expect(
      dialog.getByText(/^2 on the list match now; a newsletter would reach 1\.$/)
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Save segment' }).click();
    await expect(dialog).toBeHidden();
    await expect(rows).toHaveCount(3);
    await search.fill('MIA matching');
    await expect(rows).toHaveCount(1);
    await expect(rows.getByText(matching)).toBeVisible();

    // And on its own tab, which leads back to its people.
    await page.getByRole('link', { name: 'Segments', exact: true }).click();
    const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) });
    await expect(card).toContainText('1 person added by hand');
    await expect(card).toContainText('3 people, 2 can be emailed');
    await card.getByRole('link', { name: `3 people in ${name}` }).click();
    await expect(page.getByText(`In ${name}`)).toBeVisible();
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: 'Show the whole list' }).click();
    await expect(page.getByText(`In ${name}`)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/subscribers$/);

    // The newsletter goes to it.
    await open(page, `/admin/newsletters/${issue.id}`);
    await page.getByLabel('List or segment').selectOption({ label: name });
    await expect(page.getByText(/^3 in the segment now; 2 would get it\./)).toBeVisible();
    await page.getByRole('button', { name: 'Send now' }).click();
    await takeTurn('newsletter send', async () => {
      await page.getByRole('dialog').getByRole('button', { name: 'Send to 2' }).click();
      await expect(page.getByText('Sent', { exact: true })).toBeVisible({ timeout: 60_000 });
    });

    const recipients = (await upstreamRequests('POST', '/resend/emails/batch', issue.campaign))
      .flatMap((r) => r.body as SentEmail[])
      .flatMap((e) => e.to);
    expect([...new Set(recipients)].sort()).toEqual([matching, ticked].sort());

    await open(page, '/admin/newsletters');
    await expect(page.getByRole('link', { name: subject })).toContainText(`to ${name}`);
  });

  test('someone is unsubscribed on request', async ({ page, db }, testInfo) => {
    const email = uniqueEmail(testInfo, 'asked-us');
    await subscribe(db, [{ email, source: 'e2e' }]);
    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: `Unsubscribe ${email}` }).click();
    await expect(page.getByText(`Unsubscribed ${email}.`)).toBeVisible();

    const { data } = await db
      .from('email_suppressions')
      .select('reason, source')
      .eq('email', email);
    expect(data).toEqual([{ reason: 'manual', source: `staff:${ADMIN.email}` }]);
    await expectUnsubscribeMirrored(email);
    await show(page, 'Unsubscribed');
    await expect(page.getByText(`Unsubscribed by ${ADMIN.email}`)).toBeVisible();
  });

  test("a row opens the person's profile, with every email and what became of it", async ({
    page,
    db,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'profile');
    const source = ownSource();
    const [id] = await subscribe(db, [
      {
        email,
        first_name: 'Pia',
        last_name: 'Moss',
        phone: '+17575550144',
        source,
        ...NO_NEWSLETTERS,
      },
    ]);
    await db
      .from('newsletter_subscribers')
      .update({ momence_tags: ['founding member'] })
      .eq('id', id)
      .throwOnError();
    const name = segmentName(testInfo, 'Profile people');
    await db
      .from('newsletter_segments')
      .insert({ name, rules: { sources: [source] } })
      .throwOnError();
    const at = (time: string) => `2026-12-01T${time}:00Z`;
    await db
      .from('email_sends')
      .insert([
        {
          email,
          template: 'newsletter',
          kind: 'marketing',
          subject: 'Winter hours',
          status: 'sent',
          sent_at: at('15:00'),
          delivered_at: at('15:01'),
          clicked_at: at('16:30'),
        },
        {
          email,
          template: 'confirmation',
          kind: 'transactional',
          status: 'failed',
          error: 'No such mailbox',
          sent_at: at('14:00'),
        },
      ])
      .throwOnError();

    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    const row = page.getByRole('row').filter({ hasText: email });
    // Ticking someone is not opening them.
    await row.getByRole('checkbox').check();
    const profile = page.getByRole('dialog', { name: 'Pia Moss' });
    await expect(profile).toBeHidden();

    await row.getByRole('cell', { name: 'Moss', exact: true }).click();
    for (const text of [email, '(757) 555-0144', 'founding member', name, 'Emails (2)']) {
      await expect(profile.getByText(text, { exact: true })).toBeVisible();
    }
    const newsletter = profile.getByRole('listitem').filter({ hasText: 'Winter hours' });
    // From top to bottom, each with its time beside it.
    await expect(newsletter.getByRole('listitem')).toHaveText([
      'SentDec 1, 2026, 10:00 AM',
      'DeliveredDec 1, 2026, 10:01 AM',
      'OpenedDec 1, 2026, 11:30 AM',
      'ClickedDec 1, 2026, 11:30 AM',
    ]);
    await expect(
      profile.getByRole('listitem').filter({ hasText: 'Booking confirmation' })
    ).toContainText('No such mailbox');

    await page.keyboard.press('Escape');
    await expect(profile).toBeHidden();
    // The keyboard's way in.
    await row.getByRole('button', { name: email, exact: true }).press('Enter');
    await expect(profile).toBeVisible();

    const nobody = await page.request.get(`${API}/person?email=nobody-here@e2e.test`);
    expect(nobody.status()).toBe(404);
  });

  test("an admin edits someone's details, and Momence doesn't undo it", async ({
    page,
    db,
    as,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'edited');
    await subscribe(db, [
      { email, first_name: 'Jon', last_name: 'Reed', phone: '+17575550100', source: 'e2e' },
    ]);
    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    const row = page.getByRole('row').filter({ hasText: email });
    await row.getByRole('button', { name: email, exact: true }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: 'Edit details' }).click();
    await drawer.getByLabel('First name', { exact: true }).fill('John');
    await drawer.getByLabel('Phone', { exact: true }).fill('757-555-0111');
    await drawer.getByRole('button', { name: 'Save' }).click();
    await expect(drawer.getByRole('heading', { name: 'John Reed' })).toBeVisible();
    await expect(drawer.getByText('(757) 555-0111')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(row).toContainText('John');

    // Momence sends its own: the last name wasn't edited, so that one is taken.
    const fromMomence = async () => {
      await db
        .rpc('newsletter_subscribe', {
          p_email: email,
          p_lists: ['newsletter'],
          p_source: 'momence',
          p_first_name: 'Jonathan',
          p_last_name: 'Reid',
          p_phone: '+17575550100',
        })
        .throwOnError();
      await db
        .rpc('newsletter_set_from_momence', {
          p_people: { [email]: { phone: '+17575550100', tags: ['VIP'] } },
        })
        .throwOnError();
      const { data } = await db
        .from('newsletter_subscribers')
        .select('first_name, last_name, phone, momence_tags')
        .eq('email', email)
        .single();
      return data;
    };
    const kept = { first_name: 'John', last_name: 'Reid', momence_tags: ['vip'] };
    expect(await fromMomence()).toEqual({ ...kept, phone: '+17575550111' });

    // Emptied, it is Momence's again.
    const url = `${API}/person`;
    const emptied = await page.request.patch(url, { data: { email, phone: '' } });
    expect(emptied.status(), await emptied.text()).toBe(200);
    expect(await fromMomence()).toEqual({ ...kept, phone: '+17575550100' });

    for (const data of [{ email }, { email, phone: '555' }]) {
      expect((await page.request.patch(url, { data })).status()).toBe(400);
    }
    const nobody = { email: uniqueEmail(testInfo, 'nobody'), firstName: 'No' };
    expect((await page.request.patch(url, { data: nobody })).status()).toBe(404);
    // Someone who holds the page and isn't an admin reads it only.
    const reader = await as(EVERY_PAGE);
    const seen = await reader.get(`${url}?email=${encodeURIComponent(email)}`);
    expect(await seen.json()).toMatchObject({ canEdit: false });
    const refused = await reader.patch(url, { data: { email, firstName: 'X' } });
    expect(refused.status()).toBe(403);
  });

  test('an email can be read as it was sent, from Resend or made again', async ({
    page,
    db,
    as,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'reader');
    await subscribe(db, [{ email, first_name: 'Rea', source: 'e2e' }]);
    const kept = `e2e-kept-${crypto.randomUUID().slice(0, 8)}`;
    const issue = await draft(db, 'An old issue', { status: 'sent' });
    const sent = (row: Record<string, unknown>) => ({
      email,
      kind: 'transactional',
      status: 'sent',
      resend_id: 'e2e-gone',
      subject: null,
      send_key: null,
      ...row,
    });
    const { data } = await db
      .from('email_sends')
      .insert([
        sent({ template: 'journey', subject: 'Hello there', resend_id: kept }),
        sent({
          template: 'newsletter',
          subject: 'An old issue',
          send_key: `newsletter:${issue.id}:${email}`,
        }),
        sent({ template: 'confirmation' }),
        sent({ template: 'incident-reported', resend_id: kept }),
      ])
      .select('id, template')
      .throwOnError();
    const idOf = (template: string) => data?.find((row) => row.template === template)?.id;

    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    await page.getByRole('button', { name: email, exact: true }).click();
    const profile = page.getByRole('dialog', { name: 'Rea' });
    await profile.getByRole('button', { name: 'View email: Hello there' }).click();
    const viewer = page.getByRole('dialog', { name: `Kept ${kept}` });
    const body = viewer.frameLocator('iframe');
    await expect(body.getByText(`As it was sent, ${kept}`)).toBeVisible();
    // Pressing it would unsubscribe the person it was sent to.
    await expect(body.getByText('Unsubscribe')).not.toHaveAttribute('href');
    // Escape closes the email and leaves the profile.
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await expect(profile).toBeVisible();

    await profile.getByRole('button', { name: 'View email: An old issue' }).click();
    const old = page.getByRole('dialog', { name: 'An old issue' });
    await expect(old.frameLocator('iframe').getByText('Only for some of you.')).toBeVisible();
    await expect(old.getByText('made again from the newsletter')).toBeVisible();

    const url = `${API}/email?id=`;
    const gone = await page.request.get(`${url}${idOf('confirmation')}`);
    expect(gone.status()).toBe(404);
    expect((await gone.json()).error).toContain('30 days');
    // Staff mail is for admins, whoever holds the page.
    const reader = await as(EVERY_PAGE);
    expect((await reader.get(`${url}${idOf('incident-reported')}`)).status()).toBe(403);
    expect((await reader.get(`${url}${idOf('journey')}`)).status()).toBe(200);
  });

  test('a profile links to the guest Momence has under the same email', async ({
    page,
    db,
    as,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'guest');
    const stranger = uniqueEmail(testInfo, 'stranger');
    const { id } = await momence.addMember({ firstName: 'Gil', lastName: 'Guest', email });
    await subscribe(db, [
      { email, first_name: 'Gil', source: 'e2e' },
      { email: stranger, first_name: 'Stan', source: 'e2e' },
    ]);
    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    await page.getByRole('button', { name: email, exact: true }).click();
    const profile = page.getByRole('dialog', { name: 'Gil' });
    await expect(profile.getByRole('link', { name: 'Guest profile' })).toHaveAttribute(
      'href',
      `/admin/guests/${id}`
    );
    await profile.getByRole('button', { name: 'Close' }).click();
    await page.getByLabel('Search people').fill(stranger);
    await page.getByRole('button', { name: stranger, exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Stan' }).getByText('No guest profile with this email')
    ).toBeVisible();
    // Only for someone who can open Guests.
    const editor = await as(NEWSLETTER_EDITOR);
    expect((await editor.get(`${API}/guest?email=${email}`)).status()).toBe(403);
  });

  test('a profile shows each step of a journey, and what comes next', async ({
    page,
    db,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'traveller');
    await subscribe(db, [{ email, first_name: 'Tess', source: 'e2e' }]);
    const { data: journeys } = await db
      .from('journeys')
      .select('id, name, definition')
      .throwOnError();
    const journey = journeys?.find((row) => row.definition.steps.length > 1);
    const [first, second] = journey?.definition.steps ?? [];
    const { data: run } = await db
      .from('journey_enrollments')
      .insert({
        email,
        journey_id: journey?.id,
        status: 'active',
        enrolled_at: '2026-11-01T15:00:00Z',
        current_step_key: second.key,
        // Far off, so no run of the cron takes it.
        next_at: '2036-11-04T15:00:00Z',
      })
      .select('id')
      .single()
      .throwOnError();
    const event = (kind: string, day: number, detail: string | null = null) => ({
      enrollment_id: run?.id,
      journey_id: journey?.id,
      step_key: first.key,
      kind,
      detail,
      created_at: `2026-11-0${day}T15:00:00Z`,
    });
    await db
      .from('journey_step_events')
      .insert([
        event('enrolled', 1),
        event('deferred', 2, 'frequency-cap:2026-11-03'),
        event('sent', 3),
      ])
      .throwOnError();

    await open(page, '/admin/subscribers');
    await page.getByLabel('Search people').fill(email);
    await page.getByRole('button', { name: email, exact: true }).click();
    const profile = page.getByRole('dialog', { name: 'Tess' });
    await profile.getByRole('tab', { name: 'Journeys' }).click();
    const panel = profile.getByRole('tabpanel', { name: 'Journeys' });
    await expect(panel).toContainText(journey?.name);
    await expect(panel.locator('ol').getByRole('listitem')).toContainText([
      /Entered the journey.*Nov 1, 2026/,
      /Waiting ".+"They already got a marketing email recently.*Nov 2, 2026/,
      `Sent "${first.name || first.key}"`,
      `Next: "${second.name || second.key}"`,
    ]);
  });

  test("a profile's history says what changed, when and by whom", async ({
    page,
    db,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'history');
    await subscribe(db, [{ email, first_name: 'Hal', source: 'website_form' }]);
    await db
      .rpc('newsletter_set_from_momence', {
        p_people: { [email]: { phone: '+17575550122', tags: ['bft'] } },
      })
      .throwOnError();
    const edited = await page.request.patch(`${API}/person`, {
      data: { email, firstName: 'Hank' },
    });
    expect(edited.status(), await edited.text()).toBe(200);
    const left = await page.request.post(`${API}/unsubscribe`, { data: { email } });
    expect(left.status(), await left.text()).toBe(200);

    await open(page, '/admin/subscribers');
    await show(page, 'Everyone');
    await page.getByLabel('Search people').fill(email);
    await page.getByRole('button', { name: email, exact: true }).click();
    const profile = page.getByRole('dialog', { name: 'Hank' });
    await profile.getByRole('tab', { name: 'History' }).click();
    // The newest first.
    await expect(
      profile.getByRole('tabpanel', { name: 'History' }).getByRole('listitem')
    ).toContainText([
      `Unsubscribed by ${ADMIN.email}`,
      `Details changed by ${ADMIN.email}First name: Hal → Hank`,
      'Tags changed in MomenceAdded: bft',
      'Details changed in MomencePhone: none → (757) 555-0122',
      'Subscribed: website form',
    ]);
  });

  test('every column sorts, and one search finds people by any of them', async ({
    page,
    db,
  }, testInfo) => {
    const source = ownSource();
    const [ann, bo, cy] = ['ann', 'bo', 'cy'].map((who) => uniqueEmail(testInfo, who));
    await subscribe(
      db,
      [
        { email: ann, first_name: 'Ann', last_name: 'Young', source, created_at: daysAgo(3) },
        { email: bo, first_name: 'bo', last_name: 'Adams', source, created_at: daysAgo(100) },
        { email: cy, source, created_at: daysAgo(50) },
      ].map((person) => ({ ...person, ...NO_NEWSLETTERS }))
    );
    const inMomence = { firstName: 'E2E', lastName: 'Phone' };
    await momence.addMember({ ...inMomence, email: ann, phoneNumber: '+12125550188' });
    await momence.addMember({ ...inMomence, email: bo.toUpperCase(), phoneNumber: '7575550123' });
    // The daily refresh puts their numbers on the list.
    const refreshed = await page.request.get('/api/cron/tick?job=mailing-list-momence&force=1', {
      headers: { Authorization: `Bearer ${SECRETS.cron}` },
    });
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    const { data: stored } = await db
      .from('newsletter_subscribers')
      .select('phone')
      .eq('source', source)
      .order('email');
    expect(stored).toEqual([{ phone: '+12125550188' }, { phone: '+17575550123' }, { phone: null }]);

    await open(page, '/admin/subscribers');
    const people = page.getByRole('table', { name: 'People' });
    const rows = people.getByRole('row').filter({ has: page.getByRole('checkbox') });
    const search = page.getByLabel('Search people');
    await search.fill(source);
    // Newest first, until a heading is pressed.
    await expect(rows).toContainText([ann, cy, bo]);
    await expect(rows.first()).toContainText('(212) 555-0188');

    const sortBy = (name: string) => people.getByRole('button', { name }).click();
    await sortBy('First name');
    await expect(rows).toContainText([ann, bo, cy]);
    await sortBy('Last name');
    await expect(rows).toContainText([bo, ann, cy]);
    await expect(people.getByRole('columnheader', { name: 'Last name' })).toHaveAttribute(
      'aria-sort',
      'ascending'
    );
    // The other way round, with no name still last.
    await sortBy('Last name');
    await expect(rows).toContainText([ann, bo, cy]);
    await sortBy('Phone');
    await expect(rows).toContainText([ann, bo, cy]);

    // Only an email that went out counts, and whoever got none comes last.
    await db
      .from('email_sends')
      .insert(
        [
          { email: bo, status: 'sent', sent_at: '2026-12-02T15:00:00Z' },
          { email: ann, status: 'sent', sent_at: '2026-12-04T15:00:00Z' },
          { email: bo, status: 'failed', sent_at: '2026-12-06T15:00:00Z' },
        ].map((send) => ({ template: 'confirmation', kind: 'transactional', ...send }))
      )
      .throwOnError();
    await sortBy('Last contacted');
    await expect(rows).toContainText([ann, bo, cy]);
    await expect(rows).toContainText(['Dec 4, 2026', 'Dec 2, 2026', cy]);
    await sortBy('Last contacted');
    await expect(rows).toContainText([bo, ann, cy]);

    // Every word has to be there, in whichever column.
    for (const [words, found] of [
      [`${source} (757) 555-0123`, bo],
      [`young ANN ${source}`, ann],
      [cy, cy],
    ]) {
      await search.fill(words);
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText([found]);
    }
  });

  test('someone is added by hand, once, and never after opting out', async ({
    page,
    request,
    db,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'by-hand');
    await open(page, '/admin/subscribers');
    await page.getByRole('button', { name: 'Add a person' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a person' });
    await dialog.getByLabel('First name').fill('Hana');
    await dialog.getByLabel('Last name').fill('Bryant');
    await dialog.getByLabel('Email').fill(email.toUpperCase());
    await dialog.getByLabel('Phone').fill('(757) 555-0199');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`Added ${email}.`)).toBeVisible();
    // Searched for: other tests add people too, enough to fill the first page.
    await page.getByLabel('Search people').fill(email);
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Hana');

    const { data } = await db
      .from('newsletter_subscribers')
      .select('first_name, last_name, phone, lists, source')
      .eq('email', email);
    expect(data).toEqual([
      {
        first_name: 'Hana',
        last_name: 'Bryant',
        phone: '+17575550199',
        lists: ['newsletter'],
        source: 'added_by_staff',
      },
    ]);

    const again = await request.post(API, { data: { email, firstName: 'Other' } });
    expect(again.status()).toBe(409);
    const left = uniqueEmail(testInfo, 'left');
    await db
      .from('email_suppressions')
      .insert({ email: left, reason: 'unsubscribe', source: 'e2e' })
      .throwOnError();
    expect((await request.post(API, { data: { email: left } })).status()).toBe(409);
    expect((await request.post(API, { data: { email: 'nobody' } })).status()).toBe(400);
    const badPhone = { email: uniqueEmail(testInfo, 'bad-phone'), phone: '555' };
    expect((await request.post(API, { data: badPhone })).status()).toBe(400);
    const { data: kept } = await db
      .from('newsletter_subscribers')
      .select('email, first_name')
      .in('email', [email, left]);
    expect(kept).toEqual([{ email, first_name: 'Hana' }]);
  });

  test('people are tagged here, one or many, and Momence leaves those tags alone', async ({
    page,
    db,
  }, testInfo) => {
    const [one, two] = ['one', 'two'].map((who) => uniqueEmail(testInfo, who));
    const source = ownSource();
    await subscribe(
      db,
      [one, two].map((email) => ({ email, source, first_name: 'Tag', momence_tags: ['bft'] }))
    );
    const tag = `plunge ${crypto.randomUUID().slice(0, 8)}`;
    const stored = async () => {
      const { data } = await db
        .from('newsletter_subscribers')
        .select('email, tags, momence_tags')
        .eq('source', source)
        .throwOnError();
      return Object.fromEntries(
        (data ?? []).map((row) => [row.email, [row.tags, row.momence_tags]])
      );
    };

    // Both, from the table.
    await open(page, '/admin/subscribers');
    for (const email of [one, two]) {
      await page.getByLabel('Search people').fill(email);
      await page.getByLabel(`Tick ${email}`).check();
    }
    await page.getByLabel('New tag').fill(tag.toUpperCase());
    await page.getByRole('button', { name: 'Add tag' }).click();
    await expect(page.getByText(`Tagged 2 people ${tag}.`)).toBeVisible();
    await db
      .rpc('newsletter_set_from_momence', { p_people: { [one]: { tags: ['vip'] } } })
      .throwOnError();
    expect(await stored()).toEqual({ [one]: [[tag], ['vip']], [two]: [[tag], ['bft']] });
    const matching = await page.request.post(`${API}/segment-preview`, {
      data: { rules: { tags: [tag] } },
    });
    expect((await matching.json()).subscribers).toBe(2);
    await page.getByRole('button', { name: 'Clear', exact: true }).click();

    // One, from their profile.
    await page.getByRole('button', { name: two, exact: true }).click();
    const profile = page.getByRole('dialog', { name: 'Tag' });
    await profile.getByLabel('New tag').fill('regular');
    await profile.getByRole('button', { name: 'Add tag' }).click();
    await expect(profile.getByRole('button', { name: 'Remove tag regular' })).toBeVisible();
    await profile.getByRole('button', { name: `Remove tag ${tag}` }).click();
    await expect(profile.getByRole('button', { name: `Remove tag ${tag}` })).toBeHidden();
    expect((await stored())[two]).toEqual([['regular'], ['bft']]);
    await profile.getByRole('tab', { name: 'History' }).click();
    await expect(profile.getByRole('tabpanel', { name: 'History' })).toContainText(
      `Tags changed by ${ADMIN.email}Removed: ${tag}`
    );
  });

  test('a segment goes by the tags people have in Momence', async ({ page, db }, testInfo) => {
    const [tagged, both, untagged] = ['tagged', 'both', 'untagged'].map((who) =>
      uniqueEmail(testInfo, who)
    );
    const source = ownSource();
    await subscribe(
      db,
      // One had a tag that has since been taken off in Momence.
      [tagged, both, untagged].map((email) => ({ email, source, momence_tags: ['old tag'] }))
    );
    const vip = `VIP ${crypto.randomUUID().slice(0, 8)}`;
    const staff = `Staff ${crypto.randomUUID().slice(0, 8)}`;
    await momence.addTag(vip);
    await momence.addTag(staff);
    const inMomence = { firstName: 'E2E', lastName: 'Tag' };
    await momence.addMember({ ...inMomence, email: tagged, tags: [vip] });
    await momence.addMember({ ...inMomence, email: both, tags: [vip, staff] });
    await momence.addMember({ ...inMomence, email: untagged });
    const refreshed = await page.request.get('/api/cron/tick?job=mailing-list-momence&force=1', {
      headers: { Authorization: `Bearer ${SECRETS.cron}` },
    });
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    const { data: stored } = await db
      .from('newsletter_subscribers')
      .select('email, momence_tags')
      .eq('source', source);
    expect(Object.fromEntries((stored ?? []).map((row) => [row.email, row.momence_tags]))).toEqual({
      [tagged]: [vip.toLowerCase()],
      [both]: [staff.toLowerCase(), vip.toLowerCase()],
      [untagged]: [],
    });

    await open(page, '/admin/segments');
    await page.getByRole('button', { name: 'New segment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New segment' });
    const name = segmentName(testInfo, 'Tagged');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByText('Tagged', { exact: true }).click();
    await dialog
      .getByRole('group', { name: 'Tagged', exact: true })
      .getByLabel(vip.toLowerCase())
      .check();
    await expect(dialog.getByText(/^2 on the list match now;/)).toBeVisible();
    await dialog.getByText('Not tagged', { exact: true }).click();
    await dialog
      .getByRole('group', { name: 'Not tagged', exact: true })
      .getByLabel(staff.toLowerCase())
      .check();
    await expect(dialog.getByText(/^1 on the list match now;/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Save segment' }).click();
    await expect(dialog).toBeHidden();

    const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) });
    await expect(card).toContainText(`Tagged ${vip.toLowerCase()}`);
    await card.getByRole('link', { name: `1 person in ${name}` }).click();
    const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox') });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText([tagged]);

    // Deleted from its own tab.
    await open(page, '/admin/segments');
    page.once('dialog', (confirm) => void confirm.accept());
    await page.getByRole('button', { name: `Delete ${name}` }).click();
    await expect(page.getByText(`Deleted ${name}.`)).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test('a segment goes by the tags of the events people came to', async ({
    page,
    db,
  }, testInfo) => {
    const [came, both, noShow] = ['came', 'both', 'no-show'].map((who) =>
      uniqueEmail(testInfo, who)
    );
    const source = ownSource();
    await subscribe(
      db,
      [came, both, noShow].map((email) => ({ email, source }))
    );
    const sound = `sound ${crypto.randomUUID().slice(0, 8)}`;
    const yoga = `yoga ${crypto.randomUUID().slice(0, 8)}`;
    const ids = await Promise.all(
      [came, both, noShow].map((email) =>
        momence.addMember({ firstName: 'E2E', lastName: 'Event', email })
      )
    );
    // Two events that are over, their tags kept while they were in the feed.
    const over = sessionAround(-180);
    const [soundBath, yogaClass] = await Promise.all(
      ['Sound', 'Yoga'].map((name) => momence.addSession({ name, ...over }))
    );
    await db
      .from('momence_events')
      .insert([
        { session_id: soundBath.id, tags: [sound], ends_at: over.endsAt },
        { session_id: yogaClass.id, tags: [yoga], ends_at: over.endsAt },
      ])
      .throwOnError();
    for (const [i, checkedIn] of [true, true, false].entries()) {
      await momence.addBooking({ sessionId: soundBath.id, memberId: ids[i].id, checkedIn });
    }
    await momence.addBooking({ sessionId: yogaClass.id, memberId: ids[1].id, checkedIn: true });
    const synced = await page.request.get('/api/cron/tick?job=event-attendance', {
      headers: { Authorization: `Bearer ${SECRETS.cron}` },
    });
    expect(synced.status(), await synced.text()).toBe(200);

    await open(page, '/admin/segments');
    await page.getByRole('button', { name: 'New segment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New segment' });
    const name = segmentName(testInfo, 'Came');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByText('Came to an event tagged', { exact: true }).click();
    await dialog
      .getByRole('group', { name: 'Came to an event tagged', exact: true })
      .getByLabel(sound)
      .check();
    await expect(dialog.getByText(/^2 on the list match now;/)).toBeVisible();
    await dialog.getByText('Has not come to an event tagged', { exact: true }).click();
    await dialog
      .getByRole('group', { name: 'Has not come to an event tagged', exact: true })
      .getByLabel(yoga)
      .check();
    await expect(dialog.getByText(/^1 on the list match now;/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Save segment' }).click();
    await expect(dialog).toBeHidden();

    const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) });
    await expect(card).toContainText(`Came to an event tagged ${sound}`);
    await card.getByRole('link', { name: `1 person in ${name}` }).click();
    const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox') });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText([came]);
  });

  test('each rule narrows a segment', async ({ request, db }, testInfo) => {
    const source = ownSource();
    const recent = uniqueEmail(testInfo, 'recent');
    const longAgo = uniqueEmail(testInfo, 'long-ago');
    const clicker = uniqueEmail(testInfo, 'clicker');
    await subscribe(db, [
      { email: recent, source, lists: ['newsletter', 'volunteer'], created_at: daysAgo(2) },
      { email: longAgo, source, lists: ['newsletter'], created_at: daysAgo(200) },
      { email: clicker, source, lists: ['newsletter'], created_at: daysAgo(201) },
    ]);
    await db
      .from('email_sends')
      .insert([
        { email: clicker, template: 'newsletter', status: 'sent', clicked_at: daysAgo(10) },
        { email: longAgo, template: 'newsletter', status: 'sent', clicked_at: daysAgo(100) },
      ])
      .throwOnError();

    const size = async (rules: Record<string, unknown>) => {
      const response = await request.post(`${API}/segment-preview`, {
        data: { rules: { sources: [source], ...rules } },
      });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { subscribers: number }).subscribers;
    };
    expect(await size({})).toBe(3);
    expect(await size({ list: 'volunteer' })).toBe(1);
    expect(await size({ joinedWithinDays: 30 })).toBe(1);
    expect(await size({ joinedBeforeDays: 30 })).toBe(2);
    expect(await size({ clickedWithinDays: 30 })).toBe(1);
    expect(await size({ notClickedWithinDays: 30 })).toBe(2);
    expect(await size({ joinedBeforeDays: 30, notClickedWithinDays: 30 })).toBe(1);

    // No rules is nobody, not everybody.
    const none = await request.post(`${API}/segment-preview`, { data: { rules: {} } });
    expect(await none.json()).toEqual({ subscribers: 0, reachable: 0 });
  });

  test('a segment stays as it is while a newsletter is scheduled to it', async ({
    request,
    db,
  }, testInfo) => {
    const [first, second] = await subscribe(db, [
      { email: uniqueEmail(testInfo, 'first'), source: 'e2e' },
      { email: uniqueEmail(testInfo, 'second'), source: 'e2e' },
    ]);
    const name = segmentName(testInfo, 'Held');
    const made = await request.post(`${API}/segments`, { data: { name, subscriberIds: [first] } });
    expect(made.status(), await made.text()).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const issue = await draft(db, uniqueTag(testInfo, 'E2E held'), {
      list: 'segment',
      segment_id: id,
      status: 'sending',
      send_after: '2099-01-05T14:00:00Z',
    });
    const people = async () => {
      const { data } = await db
        .from('newsletter_segment_people')
        .select('subscriber_id')
        .eq('segment_id', id);
      return (data ?? []).map((row) => row.subscriber_id);
    };
    const addSecond = () =>
      request.patch(`${API}/segment-people`, { data: { segmentId: id, add: [second] } });
    const widen = () =>
      request.patch(`${API}/segments`, { data: { id, rules: { joinedWithinDays: 30 } } });

    expect((await addSecond()).status()).toBe(409);
    expect((await widen()).status()).toBe(409);
    expect((await request.delete(`${API}/segments?id=${id}`)).status()).toBe(409);
    expect(await people()).toEqual([first]);

    // Unscheduled: free to change, but not to remove while the draft names it.
    await db.from('newsletters').update({ status: 'draft' }).eq('id', issue.id).throwOnError();
    expect((await addSecond()).status()).toBe(200);
    expect((await people()).sort()).toEqual([first, second].sort());
    expect((await widen()).status()).toBe(200);
    const swap = await request.patch(`${API}/segment-people`, {
      data: { segmentId: id, remove: [first] },
    });
    expect(swap.status()).toBe(200);
    expect(await people()).toEqual([second]);
    expect((await request.delete(`${API}/segments?id=${id}`)).status()).toBe(409);

    const toEveryone = await request.patch(`/api/admin/newsletters/${issue.id}`, {
      data: { list: 'newsletter' },
    });
    expect(toEveryone.status(), await toEveryone.text()).toBe(200);
    expect((await request.delete(`${API}/segments?id=${id}`)).status()).toBe(200);
    const { data: kept } = await db
      .from('newsletter_segments')
      .select('rules, archived_at')
      .eq('id', id)
      .single();
    expect(kept).toEqual({ rules: { joinedWithinDays: 30 }, archived_at: expect.any(String) });

    // A removed segment can't be chosen again.
    const back = await request.patch(`/api/admin/newsletters/${issue.id}`, {
      data: { list: 'segment', segmentId: id },
    });
    expect(back.status()).toBe(400);
  });
});

test.describe('someone with only the Newsletters view', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: NEWSLETTER_EDITOR.storageState as string });

  test('gets that view of Emails, and not the subscribers', async ({ page, request }) => {
    await open(page, '/admin/emails');
    await expect(page).toHaveURL(/\/admin\/newsletters$/);
    await expect(page.getByRole('button', { name: 'New newsletter' })).toBeVisible();
    for (const name of ['Templates', 'Subscribers', 'Segments', 'Performance']) {
      await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
    }
    for (const path of ['', '/segments', '/segment-options', '/segment-people?segment=x']) {
      expect((await request.get(`${API}${path}`)).status()).toBe(403);
    }
    const segment = await request.post(`${API}/segments`, { data: { name: 'Mine' } });
    expect(segment.status()).toBe(403);
  });
});
