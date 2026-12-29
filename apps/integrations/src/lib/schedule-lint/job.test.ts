import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MomenceEvent } from '@/lib/momence-events';

const sendTemplate = vi.fn();
const fetchMomenceEvents = vi.fn();
const listStaff = vi.fn();
const listRuleRows = vi.fn();
const listResolutions = vi.fn();
const touchResolutions = vi.fn();
const getDb = vi.fn();

/** In-memory stand-in for the Upstash client: get/set/del over a Map. */
const store = new Map<string, unknown>();
const fakeRedis = {
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: unknown) => {
    store.set(key, value);
    return 'OK';
  }),
  del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
};
let redisAvailable = true;

vi.mock('@/lib/email/send', () => ({ sendTemplate: (args: unknown) => sendTemplate(args) }));
vi.mock('@/lib/momence-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence-events')>()),
  fetchMomenceEvents: () => fetchMomenceEvents(),
}));
vi.mock('@/lib/auth/access', () => ({ listStaff: () => listStaff() }));
vi.mock('@/lib/db', () => ({ getDb: () => getDb() }));
vi.mock('./store', () => ({
  listRuleRows: () => listRuleRows(),
  listResolutions: () => listResolutions(),
  touchResolutions: (_db: unknown, keys: string[]) => touchResolutions(keys),
}));
vi.mock('@pyre/webhook-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pyre/webhook-core')>()),
  getRedis: () => (redisAvailable ? fakeRedis : null),
}));

const { runScheduleLint, RESUME_KEY } = await import('./job');

/** 8am EDT on Monday 2026-09-14 — past the 3am lint hour. */
const MONDAY_8AM_ET = new Date('2026-09-14T12:00:00Z');
const DONE_KEY = 'schedule-lint:done:2026-09-14';

const ctx = { dryRun: false, timeRemainingMs: () => 50_000 };

const et = (date: string, time: string): string =>
  new Date(`${date}T${time}:00-04:00`).toISOString();

let nextId = 100;
const event = (over: Partial<MomenceEvent> = {}): MomenceEvent => ({
  id: nextId++,
  title: 'Open Hours',
  tags: ['Open Hours'],
  dateTime: et('2026-09-17', '19:00'),
  duration: 60,
  location: 'Pyre Sauna',
  capacity: 10,
  spotsRemaining: 8,
  ...over,
});

const special = (over: Partial<MomenceEvent> = {}): MomenceEvent =>
  event({ id: 1, title: 'Sound Bath', tags: ['Special Event'], duration: 120, ...over });

/** Open Hours far enough out that horizon-short stays quiet. */
const farOut = () => event({ id: 99, dateTime: et('2026-10-09', '19:00') });

const admins = [
  { id: 'a', display_name: 'Wes', email: 'wes@pyre.test', is_admin: true, active: true },
  { id: 'b', display_name: 'Sam', email: 'sam@pyre.test', is_admin: true, active: true },
  { id: 'c', display_name: 'Omar', email: 'omar@pyre.test', is_admin: false, active: true },
  { id: 'd', display_name: 'Ghost', email: null, is_admin: true, active: true },
];

const sendKeys = () => sendTemplate.mock.calls.map(([args]) => args.sendKey as string);

describe('runScheduleLint', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MONDAY_8AM_ET);
    store.clear();
    redisAvailable = true;
    sendTemplate.mockReset().mockResolvedValue({ status: 'sent', id: 're_1' });
    fetchMomenceEvents
      .mockReset()
      .mockResolvedValue([
        special(),
        event(),
        event({ dateTime: et('2026-09-17', '20:00') }),
        farOut(),
      ]);
    listStaff.mockReset().mockResolvedValue(admins);
    getDb.mockReset().mockReturnValue(null);
    listRuleRows.mockReset().mockResolvedValue([]);
    listResolutions.mockReset().mockResolvedValue([]);
    touchResolutions.mockReset().mockResolvedValue(0);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('the gate', () => {
    it('waits for the off-hours lint hour', async () => {
      vi.setSystemTime(new Date('2026-09-14T06:30:00Z')); // 2:30am EDT
      expect((await runScheduleLint(ctx)).skipped).toBe('before-lint-hour');
      expect(fetchMomenceEvents).not.toHaveBeenCalled();
    });

    it('runs once a day, then reports already-done', async () => {
      const first = await runScheduleLint(ctx);
      expect(first.trigger).toBe('daily');
      expect(first.skipped).toBeUndefined();
      expect(store.get(DONE_KEY)).toBeTruthy();

      const second = await runScheduleLint(ctx);
      expect(second.skipped).toBe('already-done');
      expect(fetchMomenceEvents).toHaveBeenCalledTimes(1);
    });

    it('runs at 3am ET', async () => {
      vi.setSystemTime(new Date('2026-09-14T07:05:00Z')); // 3:05am EDT
      const summary = await runScheduleLint(ctx);
      expect(summary.trigger).toBe('daily');
      expect(summary.sent).toBe(2);
    });

    it('waits for the hour saved on the page instead', async () => {
      getDb.mockReturnValue({});
      listRuleRows.mockResolvedValue([
        { id: 'settings', kind: 'settings', label: 'Settings', params: { runHourEt: 9 } },
      ]);
      expect((await runScheduleLint(ctx)).skipped).toBe('before-lint-hour'); // 8am EDT
      vi.setSystemTime(new Date('2026-09-14T13:05:00Z')); // 9:05am EDT
      expect((await runScheduleLint(ctx)).skipped).toBeUndefined();
    });

    it('ignores a stale dirty flag left by the old webhook trigger', async () => {
      store.set(DONE_KEY, { finishedAt: 'x' });
      store.set('schedule-lint:dirty', { reason: 'session-created', at: 'x' });
      expect((await runScheduleLint(ctx)).skipped).toBe('already-done');
      expect(fetchMomenceEvents).not.toHaveBeenCalled();
    });

    it('finishes an out-of-time run on the next tick, and clears the flag', async () => {
      store.set(DONE_KEY, { finishedAt: 'x' });
      store.set(RESUME_KEY, { at: 'x' });
      const summary = await runScheduleLint(ctx);
      expect(summary.trigger).toBe('resume');
      expect(summary.findings).toBe(2);
      expect(store.has(RESUME_KEY)).toBe(false);
    });

    it('ignores the gate when forced', async () => {
      store.set(DONE_KEY, { finishedAt: 'x' });
      const summary = await runScheduleLint({ ...ctx, force: true });
      expect(summary.trigger).toBe('forced');
      expect(summary.findings).toBe(2);
    });

    it('says so when Redis is down', async () => {
      redisAvailable = false;
      expect((await runScheduleLint(ctx)).skipped).toBe('redis-unavailable');
      // …unless forced, since the force came from something that already debounced.
      expect((await runScheduleLint({ ...ctx, force: true })).findings).toBe(2);
    });
  });

  it('reports the findings and who would be emailed on a dry run, touching nothing', async () => {
    vi.setSystemTime(new Date('2026-09-14T09:30:00Z'));
    const summary = await runScheduleLint({ ...ctx, dryRun: true });
    expect(summary).toMatchObject({
      trigger: 'dry-run',
      findings: 2,
      byRule: { 'special-event-overlap': 2 },
      bySeverity: { cancel: 2, fix: 0, notice: 0 },
      wouldSend: ['wes@pyre.test', 'sam@pyre.test'],
    });
    expect(summary.digest).toMatch(/^[0-9a-f]{12}$/);
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('emails nobody when the schedule is clean, but still marks the day done', async () => {
    fetchMomenceEvents.mockResolvedValue([
      event(),
      event({ dateTime: et('2026-09-17', '20:00') }),
      farOut(),
    ]);
    const summary = await runScheduleLint(ctx);
    expect(summary.findings).toBe(0);
    expect(summary.sent).toBe(0);
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(store.get(DONE_KEY)).toBeTruthy();
  });

  it('emails every admin under a key of week, digest, and address', async () => {
    const summary = await runScheduleLint(ctx);
    expect(summary.sent).toBe(2);
    expect(sendKeys()).toEqual([
      `schedule-lint:2026-09-14:${summary.digest}:wes@pyre.test`,
      `schedule-lint:2026-09-14:${summary.digest}:sam@pyre.test`,
    ]);
    const [args] = sendTemplate.mock.calls[0];
    expect(args).toMatchObject({
      to: 'wes@pyre.test',
      template: 'schedule-lint',
      kind: 'transactional',
      props: expect.objectContaining({ cancelCount: 2, overlaps: [expect.anything()] }),
    });
  });

  it('counts the send log turning the same list away', async () => {
    sendTemplate.mockResolvedValue({ status: 'skipped', reason: 'already-sent' });
    const summary = await runScheduleLint({ ...ctx, force: true });
    expect(summary).toMatchObject({ sent: 0, duplicates: 2, failed: [] });
  });

  it('changes the key when the list changes', async () => {
    const before = (await runScheduleLint({ ...ctx, force: true })).digest;
    fetchMomenceEvents.mockResolvedValue([special(), event(), farOut()]);
    const after = (await runScheduleLint({ ...ctx, force: true })).digest;
    expect(after).not.toBe(before);
    expect(sendKeys()[2]).toContain(after as string);
  });

  it('records a failed send and carries on to the next admin', async () => {
    sendTemplate
      .mockRejectedValueOnce(new Error('resend down'))
      .mockResolvedValueOnce({ status: 'sent' });
    const summary = await runScheduleLint(ctx);
    expect(summary).toMatchObject({ sent: 1, failed: ['wes@pyre.test'] });
  });

  it('stops before the budget runs out and leaves the resume flag for the next tick', async () => {
    let calls = 0;
    const tight = { ...ctx, timeRemainingMs: () => (calls++ === 0 ? 50_000 : 1_000) };
    const summary = await runScheduleLint(tight);
    expect(summary).toMatchObject({ sent: 1, outOfTime: true });
    expect(store.get(RESUME_KEY)).toBeTruthy();
    expect(store.has(DONE_KEY)).toBe(false);
  });

  it('skips when there is nobody to tell, and does not retry every hour', async () => {
    listStaff.mockResolvedValue([]);
    expect((await runScheduleLint(ctx)).skipped).toBe('no-admins');
    expect(store.get(DONE_KEY)).toBeTruthy();
  });

  it('runs the rules as configured in Supabase', async () => {
    getDb.mockReturnValue({});
    listRuleRows.mockResolvedValue([
      {
        id: 'special-event-overlap',
        kind: 'special-event-overlap',
        label: 'Overlaps',
        enabled: false,
        params: {},
        updated_by: null,
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
      },
    ]);
    const summary = await runScheduleLint({ ...ctx, force: true });
    expect(summary.findings).toBe(0);
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it('falls back to the default rules when the rule table cannot be read', async () => {
    getDb.mockReturnValue({});
    listRuleRows.mockRejectedValue(new Error('schedule_lint_rules: relation does not exist'));
    const summary = await runScheduleLint({ ...ctx, force: true });
    expect(summary.findings).toBe(2);
  });

  describe('resolutions', () => {
    // Fixed ids so the finding keys are known: both Open Hours slots sit
    // under the Sound Bath, so the overlap rule raises overlap:1:2 and
    // overlap:1:3.
    beforeEach(() => {
      getDb.mockReturnValue({});
      fetchMomenceEvents.mockResolvedValue([
        special({ id: 1 }),
        event({ id: 2 }),
        event({ id: 3, dateTime: et('2026-09-17', '20:00') }),
        farOut(),
      ]);
    });

    it('leaves a resolved finding out of the email and counts it', async () => {
      const before = await runScheduleLint({ ...ctx, force: true });
      expect(before.findings).toBe(2);

      sendTemplate.mockClear();
      listResolutions.mockResolvedValue([{ key: 'overlap:1:2' }]);
      const after = await runScheduleLint({ ...ctx, force: true });
      expect(after.findings).toBe(1);
      expect(after.resolved).toBe(1);
      // A shorter list is a different list — but the one finding left on it
      // went out an hour ago, so there is nothing to email about.
      expect(after.digest).not.toBe(before.digest);
      expect(after.skipped).toBe('nothing-new');
      expect(sendTemplate).not.toHaveBeenCalled();
    });

    it('sends nothing when every finding is resolved', async () => {
      listResolutions.mockResolvedValue([{ key: 'overlap:1:2' }, { key: 'overlap:1:3' }]);
      const summary = await runScheduleLint({ ...ctx, force: true });
      expect(summary.findings).toBe(0);
      expect(summary.resolved).toBe(2);
      expect(sendTemplate).not.toHaveBeenCalled();
    });

    it('touches the resolutions it raised again and reports what was pruned', async () => {
      listResolutions.mockResolvedValue([{ key: 'overlap:1:2' }, { key: 'gone:from:the:feed' }]);
      touchResolutions.mockResolvedValue(1);
      const summary = await runScheduleLint({ ...ctx, force: true });
      // Only the key this run actually raised is kept alive.
      expect(touchResolutions).toHaveBeenCalledWith(['overlap:1:2']);
      expect(summary.pruned).toBe(1);
    });

    it('reports everything when the resolutions cannot be read', async () => {
      listResolutions.mockRejectedValue(new Error('schedule_lint_resolutions: no such table'));
      const summary = await runScheduleLint({ ...ctx, force: true });
      expect(summary.findings).toBe(2);
      expect(summary.resolved).toBe(0);
    });

    it('does not write resolutions on a dry run', async () => {
      await runScheduleLint({ ...ctx, dryRun: true });
      expect(touchResolutions).not.toHaveBeenCalled();
    });
  });

  describe('the quiet gate', () => {
    // Fixed ids again: the Sound Bath is 1, the two Open Hours slots under it
    // are 2 and 3, so the overlap rule raises overlap:1:2 and overlap:1:3.
    const START: Record<number, string> = { 2: '19:00', 3: '20:00', 4: '20:30' };
    const feed = (...ids: number[]): MomenceEvent[] => [
      special({ id: 1 }),
      ...ids.map((id) => event({ id, dateTime: et('2026-09-17', START[id]) })),
      farOut(),
    ];

    it('stays quiet when a run only loses a finding', async () => {
      fetchMomenceEvents.mockResolvedValue(feed(2, 3));
      const first = await runScheduleLint({ ...ctx, force: true });
      expect(first).toMatchObject({ findings: 2, newFindings: 2, sent: 2 });

      // The 7pm slot has finished and dropped out of the Momence feed. The
      // list is shorter, and its digest different, but this is the clock
      // moving, not the schedule changing.
      sendTemplate.mockClear();
      fetchMomenceEvents.mockResolvedValue(feed(3));
      const second = await runScheduleLint({ ...ctx, force: true });
      expect(second).toMatchObject({ findings: 1, newFindings: 0, skipped: 'nothing-new' });
      expect(second.digest).not.toBe(first.digest);
      expect(sendTemplate).not.toHaveBeenCalled();
    });

    it('emails the moment something new turns up', async () => {
      fetchMomenceEvents.mockResolvedValue(feed(2, 3));
      await runScheduleLint({ ...ctx, force: true });

      sendTemplate.mockClear();
      fetchMomenceEvents.mockResolvedValue(feed(2, 3, 4));
      const summary = await runScheduleLint({ ...ctx, force: true });
      // One new finding, and the email carries the whole open list with it.
      expect(summary).toMatchObject({ findings: 3, newFindings: 1, sent: 2 });
      expect(sendTemplate.mock.calls[0][0].props).toMatchObject({ cancelCount: 3 });
    });

    it('sends anyway when an admin asks for the report by hand', async () => {
      fetchMomenceEvents.mockResolvedValue(feed(2, 3));
      await runScheduleLint({ ...ctx, force: true });

      sendTemplate.mockClear();
      const summary = await runScheduleLint({ ...ctx, force: true }, { resend: true });
      expect(summary).toMatchObject({ newFindings: 0, sent: 2 });
      expect(summary.skipped).toBeUndefined();
    });

    it('remembers nothing from a run whose send threw, so the next one retries', async () => {
      fetchMomenceEvents.mockResolvedValue(feed(2, 3));
      sendTemplate.mockRejectedValueOnce(new Error('resend down'));
      expect(await runScheduleLint({ ...ctx, force: true })).toMatchObject({
        sent: 1,
        failed: ['wes@pyre.test'],
      });

      const retry = await runScheduleLint({ ...ctx, force: true });
      expect(retry).toMatchObject({ newFindings: 2, sent: 2 });
    });

    it('reports everything when Redis cannot say what went out', async () => {
      redisAvailable = false;
      fetchMomenceEvents.mockResolvedValue(feed(2, 3));
      expect(await runScheduleLint({ ...ctx, force: true })).toMatchObject({
        newFindings: 2,
        sent: 2,
      });
    });

    it('comes back with a still-open list when the week turns over', async () => {
      // Far enough out that the same sessions are still ahead of us next week.
      const october = [
        special({ id: 1, dateTime: et('2026-10-01', '19:00') }),
        event({ id: 2, dateTime: et('2026-10-01', '19:00') }),
        farOut(),
      ];
      fetchMomenceEvents.mockResolvedValue(october);
      expect((await runScheduleLint(ctx)).sent).toBe(2);

      // Tuesday: the same finding, and the admins have already heard it.
      sendTemplate.mockClear();
      vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
      expect((await runScheduleLint(ctx)).skipped).toBe('nothing-new');
      expect(sendTemplate).not.toHaveBeenCalled();

      // The following Monday it reads as news again — the weekly reminder.
      vi.setSystemTime(new Date('2026-09-21T12:00:00Z'));
      const monday = await runScheduleLint(ctx);
      expect(monday).toMatchObject({ findings: 1, newFindings: 1, sent: 2 });
      expect(sendKeys().at(-1)).toContain('schedule-lint:2026-09-21:');
    });
  });

  it('surfaces a Momence outage as an error and leaves nothing marked done', async () => {
    fetchMomenceEvents.mockRejectedValue(new Error('Momence Events API returned 503'));
    await expect(runScheduleLint(ctx)).rejects.toThrow('503');
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(store.has(DONE_KEY)).toBe(false);
  });
});
