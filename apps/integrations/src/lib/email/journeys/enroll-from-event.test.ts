import { beforeEach, describe, expect, it, vi } from 'vitest';
import { definitionSchema, type JourneyRecord } from './schema';

// enrollFromEvent / enrollFromPurchase / enrollFromMailingList: a Momence
// event or a mailing-list sign-up hands someone to a journey and the journey
// either enrolls them or writes down why not (journey_step_events, kind
// not-enrolled). Momence and Supabase are faked.

const inserts: Record<string, Record<string, unknown>[]> = {};
const results: Record<string, { data: unknown; error: unknown }> = {};
let dbAvailable = true;

/** A supabase-js stand-in: every call chains, awaiting yields the result for table.op. */
function fakeTable(table: string) {
  let op = 'select';
  const chain: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'then') {
          const result = results[`${table}.${op}`] ?? { data: null, error: null };
          return (resolve: (value: unknown) => void) => resolve(result);
        }
        return (...args: unknown[]) => {
          if (prop === 'insert') {
            op = 'insert';
            inserts[table] ??= [];
            inserts[table].push(args[0] as Record<string, unknown>);
          }
          return chain;
        };
      },
    }
  );
  return chain;
}

const loadJourneys = vi.fn<() => Promise<JourneyRecord[]>>();
const isAllowed = vi.fn<(email: string) => boolean>();
const fetchHostMember = vi.fn();
const findMemberByEmail = vi.fn();
const assignMemberTag = vi.fn();
const isMemberFirstBooking = vi.fn();
const lookupSuppression = vi.fn<(email: string) => Promise<boolean | null>>();
const sendTemplate = vi.fn();

vi.mock('@pyre/webhook-core', () => ({
  createWebhookLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  getRedis: () => null,
}));
vi.mock('@/lib/analytics/posthog', () => ({ captureEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/db', () => ({
  getDb: () => (dbAvailable ? { from: fakeTable } : null),
}));
vi.mock('@/lib/email/dev-mode', () => ({
  getEmailGate: async () => ({ isAllowed, isLive: () => true, overrides: {} }),
}));
vi.mock('@/lib/email/send', () => ({
  sendTemplate: (...args: unknown[]) => sendTemplate(...args),
}));
vi.mock('@/lib/email/suppression', () => ({
  lookupSuppression: (email: string) => lookupSuppression(email),
}));
vi.mock('@/lib/momence/host-api', () => ({
  assignMemberTag: (...args: unknown[]) => assignMemberTag(...args),
  fetchHostMember: (...args: unknown[]) => fetchHostMember(...args),
  fetchMembersFiltered: vi.fn(),
  fetchMemberActivePacks: vi.fn(async () => []),
  fetchMemberBoughtMemberships: vi.fn(async () => []),
  fetchSessionBookings: vi.fn(async () => []),
  findMemberByEmail: (...args: unknown[]) => findMemberByEmail(...args),
  getIntroOfferMembershipIds: vi.fn(async () => []),
  getTagIdByName: vi.fn(async () => 7),
  removeMemberTag: vi.fn(),
}));
vi.mock('@/lib/momence/members', () => ({
  isMemberFirstBooking: (...args: unknown[]) => isMemberFirstBooking(...args),
}));
vi.mock('./store', () => ({ loadJourneys: () => loadJourneys() }));

const { enrollFromEvent, runStepNow } = await import('./engine');

function journey(
  id: string,
  trigger: Record<string, unknown>,
  extra: Partial<JourneyRecord> & { enrollIf?: unknown[] } = {}
): JourneyRecord {
  const { enrollIf = [], ...rest } = extra;
  return {
    id,
    name: id,
    enabled: true,
    testMode: false,
    archived: false,
    revision: 1,
    updatedAt: '2026-11-06T00:00:00Z',
    updatedBy: null,
    definition: definitionSchema.parse({
      trigger,
      enrollIf,
      steps: [
        { key: 'hello', timing: { anchor: 'previous', offsetHours: 1 }, content: { type: 'none' } },
      ],
    }),
    ...rest,
  };
}

const forest = {
  memberId: 31433182,
  email: 'Forrest@Example.com',
  firstName: 'Forest',
  lastName: 'Schmidt',
};

const purchase = {
  type: 'purchase' as const,
  ...forest,
  saleId: 1,
  itemType: 'membership',
  itemName: 'Unlimited Intro',
  saleItemId: 2,
  unitPrice: '79.00',
  kind: 'intro_offer' as const,
};

const booking = {
  type: 'session-booked' as const,
  ...forest,
  sessionId: 10,
  sessionBookingId: 11,
};

function notEnrolledRows() {
  return (inserts.journey_step_events ?? []).filter((r) => r.kind === 'not-enrolled');
}

beforeEach(() => {
  for (const key of Object.keys(inserts)) delete inserts[key];
  for (const key of Object.keys(results)) delete results[key];
  dbAvailable = true;
  isAllowed.mockReset().mockReturnValue(true);
  fetchHostMember.mockReset().mockResolvedValue({ id: forest.memberId, customerTags: [] });
  findMemberByEmail.mockReset().mockResolvedValue(null);
  assignMemberTag.mockReset();
  isMemberFirstBooking.mockReset();
  lookupSuppression.mockReset().mockResolvedValue(false);
  sendTemplate.mockReset().mockResolvedValue({ status: 'sent' });
  loadJourneys.mockReset();
});

describe('enrollFromPurchase', () => {
  it('writes a not-enrolled row naming the entry condition that did not hold', async () => {
    loadJourneys.mockResolvedValue([
      journey(
        'intro-to-membership',
        { type: 'purchased', kinds: ['intro_offer'] },
        { enrollIf: [{ type: 'has-tag', tag: 'vip' }] }
      ),
    ]);

    await enrollFromEvent(purchase);

    expect(inserts.journey_enrollments).toBeUndefined();
    expect(notEnrolledRows()).toEqual([
      {
        enrollment_id: null,
        journey_id: 'intro-to-membership',
        member_id: forest.memberId,
        email: 'forrest@example.com',
        step_key: null,
        kind: 'not-enrolled',
        detail: 'enroll-if:has-tag',
      },
    ]);
  });

  it('marks a negated condition with not-', async () => {
    fetchHostMember.mockResolvedValue({
      id: forest.memberId,
      customerTags: [{ name: 'staff' }],
    });
    loadJourneys.mockResolvedValue([
      journey(
        'j',
        { type: 'purchased' },
        { enrollIf: [{ type: 'has-tag', tag: 'staff', negate: true }] }
      ),
    ]);

    await enrollFromEvent(purchase);

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['enroll-if:not-has-tag']);
  });

  it('records a test-mode refusal for an address off the whitelist', async () => {
    isAllowed.mockReturnValue(false);
    loadJourneys.mockResolvedValue([journey('j', { type: 'purchased' }, { testMode: true })]);

    await enrollFromEvent(purchase);

    expect(fetchHostMember).not.toHaveBeenCalled();
    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['not-whitelisted']);
  });

  it('records someone already in the journey', async () => {
    results['journey_enrollments.select'] = {
      data: { status: 'active', cycle: 0, ended_at: null, updated_at: '2026-11-01T00:00:00Z' },
      error: null,
    };
    loadJourneys.mockResolvedValue([journey('j', { type: 'purchased' })]);

    await enrollFromEvent(purchase);

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['already-enrolled']);
  });

  it('records a check that threw, and still warns instead of failing the trigger', async () => {
    fetchHostMember.mockRejectedValue(new Error('Momence 503'));
    loadJourneys.mockResolvedValue([
      journey('j', { type: 'purchased' }, { enrollIf: [{ type: 'has-tag', tag: 'vip' }] }),
    ]);

    await expect(enrollFromEvent(purchase)).resolves.toBeUndefined();

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['check-failed:Momence 503']);
  });

  it('writes nothing but the enrollment when they get in', async () => {
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([journey('j', { type: 'purchased' })]);

    await enrollFromEvent(purchase);

    expect(inserts.journey_enrollments).toHaveLength(1);
    expect(notEnrolledRows()).toEqual([]);
    expect(inserts.journey_step_events?.map((r) => r.kind)).toEqual(['enrolled']);
  });

  it('never fails the trigger when the log write itself fails', async () => {
    results['journey_step_events.insert'] = { data: null, error: { message: 'down' } };
    loadJourneys.mockResolvedValue([
      journey('j', { type: 'purchased' }, { enrollIf: [{ type: 'has-tag', tag: 'vip' }] }),
    ]);

    await expect(enrollFromEvent(purchase)).resolves.toBeUndefined();
  });
});

describe('enrollFromEvent (session booked)', () => {
  it('records a repeat booking on a first-booking-only journey', async () => {
    isMemberFirstBooking.mockResolvedValue(false);
    loadJourneys.mockResolvedValue([
      journey('post-first-visit', { type: 'session-booked', firstBookingOnly: true }),
    ]);

    await enrollFromEvent(booking);

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['not-first-booking']);
  });

  it('treats an unknown booking history as not the first booking', async () => {
    isMemberFirstBooking.mockResolvedValue(null);
    loadJourneys.mockResolvedValue([
      journey('post-first-visit', { type: 'session-booked', firstBookingOnly: true }),
    ]);

    await enrollFromEvent(booking);

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['not-first-booking']);
  });

  it('records a failed entry condition on a booking journey too', async () => {
    loadJourneys.mockResolvedValue([
      journey('j', { type: 'session-booked' }, { enrollIf: [{ type: 'has-tag', tag: 'vip' }] }),
    ]);

    await enrollFromEvent(booking);

    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['enroll-if:has-tag']);
  });
});

const signup = {
  type: 'mailing-list-joined' as const,
  email: 'new@example.com',
  lists: ['newsletter' as const],
  source: 'website_form',
};

const welcome = (trigger: Record<string, unknown> = {}, extra = {}) =>
  journey('welcome', { type: 'mailing-list-joined', ...trigger }, extra);

describe('enrollFromMailingList', () => {
  it('enrolls a new address that is not a Momence customer by email', async () => {
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(findMemberByEmail).toHaveBeenCalledWith('new@example.com');
    expect(inserts.journey_enrollments).toHaveLength(1);
    expect(inserts.journey_enrollments[0]).toMatchObject({
      journey_id: 'welcome',
      member_id: null,
      email: 'new@example.com',
      cycle: 0,
    });
    expect(inserts.journey_step_events?.map((r) => [r.kind, r.member_id])).toEqual([
      ['enrolled', null],
    ]);
  });

  it('enrolls an address that belongs to a Momence customer as that member', async () => {
    findMemberByEmail.mockResolvedValue({
      id: forest.memberId,
      email: 'new@example.com',
      firstName: 'Forest',
      lastName: 'Schmidt',
      customerTags: [],
    });
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments?.[0]).toMatchObject({ member_id: forest.memberId });
  });

  it('enrolls by email when Momence cannot be reached', async () => {
    findMemberByEmail.mockRejectedValue(new Error('Momence 503'));
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments?.[0]).toMatchObject({ member_id: null });
  });

  it('never enrolls a suppressed address, and never looks it up in Momence', async () => {
    lookupSuppression.mockResolvedValue(true);
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments).toBeUndefined();
    expect(findMemberByEmail).not.toHaveBeenCalled();
    expect(notEnrolledRows()).toEqual([
      {
        enrollment_id: null,
        journey_id: 'welcome',
        member_id: null,
        email: 'new@example.com',
        step_key: null,
        kind: 'not-enrolled',
        detail: 'suppressed',
      },
    ]);
  });

  it('enrolls nobody when the suppression list cannot be read', async () => {
    lookupSuppression.mockResolvedValue(null);
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments).toBeUndefined();
    expect(notEnrolledRows().map((r) => r.detail)).toEqual([
      'check-failed:the suppression list could not be read',
    ]);
  });

  it('does not restart the journey for someone who went through it', async () => {
    results['journey_enrollments.select'] = {
      data: {
        status: 'completed',
        cycle: 0,
        ended_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
      error: null,
    };
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments).toBeUndefined();
    expect(notEnrolledRows().map((r) => r.detail)).toEqual(['already-enrolled']);
  });

  it('records an enrollment that could not be saved, since a repeat sign-up fires nothing', async () => {
    results['journey_enrollments.insert'] = {
      data: null,
      error: { code: '08006', message: 'down' },
    };
    loadJourneys.mockResolvedValue([welcome()]);

    await enrollFromEvent(signup);

    expect(notEnrolledRows().map((r) => [r.email, r.detail])).toEqual([
      ['new@example.com', 'check-failed:the enrollment could not be saved'],
    ]);
  });

  it('ignores Momence customers and imported lists, whatever the trigger names', async () => {
    loadJourneys.mockResolvedValue([welcome({ sources: ['momence', 'mailchimp-import'] })]);

    await enrollFromEvent({ ...signup, source: 'momence' });
    await enrollFromEvent({ ...signup, source: 'mailchimp-import' });

    expect(loadJourneys).not.toHaveBeenCalled();
    expect(inserts.journey_enrollments).toBeUndefined();
    expect(inserts.journey_step_events).toBeUndefined();
  });

  it('only enrolls from the list and sources the trigger names', async () => {
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([
      journey('volunteers', { type: 'mailing-list-joined', list: 'volunteer' }),
      journey('popup-only', { type: 'mailing-list-joined', sources: ['promo_popup'] }),
      journey('footer', { type: 'mailing-list-joined', sources: ['website_form'] }),
      journey('switched-off', { type: 'mailing-list-joined' }, { enabled: false }),
    ]);

    await enrollFromEvent(signup);

    expect(inserts.journey_enrollments?.map((r) => r.journey_id)).toEqual(['footer']);
    expect(notEnrolledRows()).toEqual([]);
  });

  it('reads Momence conditions as "no" for someone who is not a customer', async () => {
    results['journey_enrollments.insert'] = { data: { id: 'e1' }, error: null };
    loadJourneys.mockResolvedValue([
      journey(
        'members-only',
        { type: 'mailing-list-joined' },
        { enrollIf: [{ type: 'has-tag', tag: 'vip' }] }
      ),
      journey(
        'not-yet-members',
        { type: 'mailing-list-joined' },
        { enrollIf: [{ type: 'has-active-membership', negate: true }] }
      ),
    ]);

    await enrollFromEvent(signup);

    expect(fetchHostMember).not.toHaveBeenCalled();
    expect(notEnrolledRows().map((r) => [r.journey_id, r.detail])).toEqual([
      ['members-only', 'enroll-if:has-tag'],
    ]);
    expect(inserts.journey_enrollments?.map((r) => r.journey_id)).toEqual(['not-yet-members']);
  });
});

describe('a step for someone enrolled by email', () => {
  const definition = definitionSchema.parse({
    trigger: { type: 'mailing-list-joined' },
    steps: [
      {
        key: 'hello',
        timing: { anchor: 'trigger', offsetHours: 0 },
        sendImmediately: true,
        actions: [{ type: 'add-tag', tag: 'Welcomed' }],
        content: {
          type: 'blocks',
          subject: 'Welcome',
          blocks: [{ type: 'heading', text: 'Hi {{firstName|there}}' }],
        },
      },
    ],
  });
  const record: JourneyRecord = {
    ...journey('welcome', { type: 'mailing-list-joined' }),
    definition,
  };
  const row = {
    id: 'e1',
    journey_id: 'welcome',
    member_id: null,
    email: 'new@example.com',
    step: 0,
    current_step_key: 'hello',
    cycle: 0,
    next_at: '2026-12-01T00:00:00Z',
    status: 'active',
    exit_reason: null,
    anchor_at: '2026-12-01T00:00:00Z',
    context: {},
    last_step_at: null,
    ended_at: null,
    enrolled_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  };

  it('sends under an email send key and skips tag actions while they are not a customer', async () => {
    results['journey_enrollments.select'] = { data: row, error: null };

    const result = await runStepNow(record, 'e1');

    expect(result).toMatchObject({ ok: true, outcome: { kind: 'sent' } });
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    expect(sendTemplate.mock.calls[0][0]).toMatchObject({
      to: 'new@example.com',
      sendKey: 'journey:welcome:email:new@example.com:hello',
      memberId: undefined,
      props: { firstName: '', blocks: [{ type: 'heading', text: 'Hi there' }] },
    });
    expect(fetchHostMember).not.toHaveBeenCalled();
    expect(assignMemberTag).not.toHaveBeenCalled();
  });

  it('uses their Momence account once they have one, keeping the email send key', async () => {
    findMemberByEmail.mockResolvedValue({
      id: 99,
      email: 'new@example.com',
      firstName: 'Nia',
      lastName: 'Lee',
      customerTags: [],
    });
    results['journey_enrollments.select'] = { data: row, error: null };

    await runStepNow(record, 'e1');

    expect(sendTemplate.mock.calls[0][0]).toMatchObject({
      sendKey: 'journey:welcome:email:new@example.com:hello',
      memberId: 99,
      props: { firstName: 'Nia' },
    });
    expect(assignMemberTag).toHaveBeenCalledWith(99, 7);
  });
});
