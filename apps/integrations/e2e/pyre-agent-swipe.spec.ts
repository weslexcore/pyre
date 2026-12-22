// Deciding what Pyre Agent suggested with a swipe, in the chat: right applies
// or approves, left dismisses, on the changes it proposed and on the
// suggestions it filed. The same cards are drawn under its replies in a
// task's comments.
//
// Real touches, through the browser's own input pipeline, so that what else
// listens for them (the history drawer's edge pull, scrolling) is in play.
// That needs Chrome's protocol, so this runs on mobile Chrome only.

import type { Locator, Page } from '@playwright/test';
import { ask, eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { ADMIN, SCHEDULER, STAFF, STAFF_2 } from './roles';
import { open } from './test';

test.describe.configure({ mode: 'parallel' });
test.skip(
  ({ browserName, isMobile }) => browserName !== 'chromium' || !isMobile,
  'touches need Chrome on a phone'
);

/** Drag a finger `dx` across, starting `from` px into the element. */
async function swipe(page: Page, on: Locator, dx: number, from?: { x: number; y: number }) {
  await on.scrollIntoViewIfNeeded();
  const box = await on.boundingBox();
  if (!box) throw new Error('nothing to swipe');
  const x = box.x + (from?.x ?? box.width / 2);
  const y = box.y + (from?.y ?? Math.min(12, box.height / 2));
  const touch = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at === undefined ? [] : [{ x: at, y, id: 1 }],
    });
  await send('touchStart', x);
  for (let step = 1; step <= 10; step++) await send('touchMove', x + (dx * step) / 10);
  await send('touchEnd');
  await touch.detach();
}

const historyDrawer = (page: Page) => page.getByRole('dialog', { name: /history/i });

test.describe('changes it proposed', () => {
  test.use({ storageState: SCHEDULER.storageState as string });

  test('right applies, left dismisses, and a short drag does neither', async ({
    page,
    db,
    marker,
    seedShift,
    staffId,
  }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const swap = (rationale: string) => ({
      tool: 'propose_shift_crew',
      input: {
        changes: [
          {
            op: 'replace',
            shiftId: shift.id,
            person: STAFF.displayName,
            with: STAFF_2.displayName,
          },
        ],
        rationale,
      },
    });
    await eve.script(marker, [
      { calls: [swap('keep this'), swap('drop this')], answer: `Two to look at ${marker}.` },
    ]);
    await openChat(page);
    await ask(page, `Swap them ${marker}`, `Two to look at ${marker}.`);
    const cards = page.getByRole('region', { name: 'Proposed changes' }).locator('> ul > li');
    const keep = cards.filter({ hasText: 'keep this' });
    const drop = cards.filter({ hasText: 'drop this' });

    await swipe(page, drop, -50);
    await swipe(page, drop, 50);
    await expect(drop.getByRole('button', { name: 'Apply' })).toBeEnabled();

    await swipe(page, drop, -150);
    await expect(drop).toContainText('Dismissed');
    await expect(keep.getByRole('button', { name: 'Apply' })).toBeEnabled();

    // From the card's very edge, where the history drawer is pulled out elsewhere.
    await swipe(page, keep, 150, { x: 4, y: 12 });
    await expect(keep).toContainText('Applied', { timeout: 30_000 });
    await expect(historyDrawer(page)).toHaveCount(0);
    const { data } = await db.from('shift_assignments').select('staff_id').eq('shift_id', shift.id);
    expect(data).toEqual([{ staff_id: await staffId(STAFF_2) }]);
  });
});

test.describe('suggestions it filed', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('an open one swipes from its text boxes too, but not from the one being typed in', async ({
    page,
    db,
    request,
    marker,
  }) => {
    await eve.script(marker, [{ answer: `Filed it ${marker}.` }]);
    await openChat(page);
    await ask(page, `Write that up ${marker}`, `Filed it ${marker}.`);
    const session = await eve.knowledgeSession(marker);
    try {
      const slug = `swipe-${marker.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      const filed = await pyreOp(
        request,
        ADMIN.email,
        'suggest',
        {
          kind: 'sop.create',
          payload: {
            title: `Swiped away ${marker}`,
            slug,
            category: 'Guests',
            contentMd: '# Swiped away\n\n- One step',
          },
          rationale: 'Asked for in the chat.',
        },
        session.id
      );
      expect(filed.status, JSON.stringify(filed.body)).toBe(200);
      await openChat(page, session.id);

      const card = page.getByRole('region', { name: 'Suggestions' });
      const reason = card.getByLabel('Reason');
      await expect(reason).toBeVisible({ timeout: 15_000 });

      // Typing in it: a drag there is the text's.
      await reason.fill('not needed');
      await reason.focus();
      await swipe(page, reason, -150);
      await expect(card.getByRole('button', { name: 'Dismiss' })).toBeEnabled();

      // Left alone, the same box is part of the card.
      await reason.blur();
      await swipe(page, reason, -150);
      await expect(card).toContainText('dismissed by', { timeout: 15_000 });
      await expect(card).toContainText('not needed');
    } finally {
      await db.from('agent_suggestions').delete().eq('agent_session_id', session.id);
      await db.from('agent_suggestion_runs').delete().eq('source_id', session.id);
      await db.from('staff_notifications').delete().eq('source_id', session.id);
    }
  });
});

test.describe('under its reply in a task’s comments', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('a proposed change swipes away without closing the task', async ({
    as,
    db,
    page,
    marker,
  }) => {
    const admin = await as(ADMIN);
    const slug = `e2e-swipe-${Math.random().toString(36).slice(2, 10)}`;
    const board = await admin.post('/api/admin/boards', {
      data: {
        name: `E2E swipe ${slug}`,
        slug,
        cardNoun: 'task',
        columns: [
          { key: 'todo', label: 'To do', kind: 'open' },
          { key: 'done', label: 'Done', kind: 'done' },
        ],
      },
    });
    expect(board.status(), await board.text()).toBe(201);
    try {
      const title = `Order towels ${slug}`;
      const made = await admin.post('/api/admin/board-cards', { data: { board: slug, title } });
      expect(made.status(), await made.text()).toBe(201);
      const { card } = (await made.json()) as { card: { id: string } };
      const rename = (to: string) => ({
        tool: 'propose_card_update',
        input: { cardId: card.id, title: `${to} ${slug}` },
      });
      await eve.script(marker, [
        { calls: [rename('Not this'), rename('Bath towels')], answer: `Two names ${marker}.` },
      ]);
      const posted = await admin.post('/api/admin/board-events', {
        data: { cardId: card.id, note: `@pyre suggest a better name ${marker}` },
      });
      expect(posted.status(), await posted.text()).toBe(201);
      const session = await eve.knowledgeSession(marker);
      await expect
        .poll(async () => (await eve.knowledgeSession(marker)).state, { timeout: 15_000 })
        .toBe('waiting');
      await eve.reportMention(session.id);

      await open(page, `/admin/boards/${slug}#card-${card.id}`);
      const work = page.getByTestId('agent-reply-work');
      const drop = work.locator('[data-swipe-row]').filter({ hasText: 'Not this' });
      const keep = work.locator('[data-swipe-row]').filter({ hasText: 'Bath towels' });
      await swipe(page, drop, -150);
      await expect(drop).toContainText('Dismissed');
      await swipe(page, keep, 150);
      await expect(keep).toContainText('Applied', { timeout: 15_000 });
      await expect(page.getByLabel('Add a comment')).toBeVisible();
      const { data } = await db.from('board_cards').select('title').eq('id', card.id).single();
      expect(data).toEqual({ title: `Bath towels ${slug}` });
    } finally {
      // Off the page first: an open task asks after its comments, and the card is about to go.
      await page.goto('about:blank');
      const { data } = await db.from('boards').select('id').eq('slug', slug).maybeSingle();
      if (data) {
        await db.from('board_cards').delete().eq('board_id', data.id);
        await db.from('boards').delete().eq('id', data.id);
      }
    }
  });
});
