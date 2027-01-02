// The mailing list: an area of Pyre Agent's work, loaded as the `mailing-list` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { propose } from '../boards';
import { type Area, areaTool, has, scopeOf } from './area';

const GUIDE = `- "Is Maria on the list", "who joined this week", "who
  unsubscribed" go to \`get_subscribers\`; "what has Maria been sent", "did
  they click it", "which journey are they in" to the same tool with their
  \`email\`. "What segments do we have", "how many people clicked in the
  last month" go to \`get_segments\` (\`rules\` counts who would match
  without making anything). For how many, give the number, not the names;
  show people only when who they are is the question, and give a phone
  number only when asked for it. This is the one place an email address
  may be shown, to the person asking and nowhere else: not in a task, a
  message, an email, a page you build, or a web search. For how emails did
  overall, use \`get_email_stats\`; those numbers are read only.
- The mailing list and its segments are proposals too; never
  suggestions, for people with the Subscribers page:
  \`propose_new_subscribers\`, \`propose_subscriber_change\` (tags, and for an
  admin a name or phone number), \`propose_unsubscribe\`,
  \`propose_new_segment\`, \`propose_segment_change\` and
  \`propose_segment_removal\`. Adding someone emails them the welcome email,
  so only add people the person says asked to join. Unsubscribe someone only
  when the person names them; it cannot be undone. Tags here are the team's
  own: never say they changed anything in Momence, where tags are kept
  apart. To send a newsletter to a segment, make the segment, then say the
  issue's list is chosen on its own page.
`;

export const mailingList: Area = {
  description:
    'The newsletter mailing list: who is on it, joined or unsubscribed, what one subscriber was sent, segments; and adding, changing, tagging or unsubscribing people and making segments.',
  available: (scope) => has(scope, 'subscribers', 'segments'),
  guide: GUIDE,
  tools: {
    get_subscribers: areaTool({
      description:
        'The mailing list (/admin/subscribers): who is on it, or left it, 50 a page, with each person\'s name, email, status, date joined, source and date last contacted, and the total. Filter by query (words from a name, email, phone number or source), status, or segment. With email, that one person in full instead: phone, tags (Momence\'s and the team\'s own), segments, each journey they are or were in with its steps, the emails sent to them with whether each was delivered and clicked, and the history of their subscription and details. For "is Maria on the list?", "who unsubscribed lately?" (status unsubscribed), "what have we sent Sam?". For counts alone, use get_segments.',
      inputSchema: z.object({
        email: z.string().max(320).optional().describe('One person in full; leave the other filters out.'),
        query: z.string().max(100).optional(),
        status: z
          .enum(['subscribed', 'unsubscribed', 'bounced', 'complained', 'all'])
          .optional()
          .describe('Default subscribed.'),
        segment: z.string().max(80).optional().describe('A segment by name or id.'),
        sortBy: z
          .enum(['firstName', 'lastName', 'email', 'phone', 'joined', 'source', 'lastContacted', 'status'])
          .optional()
          .describe('Default joined, newest first.'),
        order: z.enum(['asc', 'desc']).optional(),
        page: z.number().int().min(1).max(10000).optional().describe('From 1.'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'subscribers', input, ctx.abortSignal);
      },
    }),
    get_segments: areaTool({
      description:
        'The mailing list\'s segments (/admin/segments): each with its rules (raw and in words), how many people are in it, how many a newsletter would reach, and how many were added by hand; plus how many people the whole list holds by status, and the tags and sources rules can use. With rules, only how many people would match them, making nothing: for "how many people clicked in the last 30 days?" or before propose_new_segment.',
      inputSchema: z.object({
        rules: z.object({
          sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
          tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
          withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
          joinedWithinDays: z.number().int().min(1).max(3650).optional(),
          joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
          clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
          notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
        }).optional().describe('Count who matches all of these.'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'segments', input, ctx.abortSignal);
      },
    }),
    propose_new_subscribers: areaTool({
      description:
        'Propose adding people to the mailing list (/admin/subscribers), up to 20 at once. Each gets the welcome email when it is applied, so only people the person says asked to join. Refused for someone already on it, and for anyone who opted out or whose email bounced. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        people: z
          .array(
            z.object({
              email: z.string().max(320),
              firstName: z.string().max(100).optional(),
              lastName: z.string().max(100).optional(),
              phone: z.string().max(40).optional(),
            }),
          )
          .min(1)
          .max(20),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.add', input);
      },
    }),
    propose_subscriber_change: areaTool({
      description:
        'Propose adding or removing the team\'s own tags on people on the mailing list ("tag everyone who clicked last month as warm"), or, for an admin, correcting one person\'s name or phone number. Say who with exactly one of people (their emails, from get_subscribers), segment (everyone in it now) or rules (everyone who matches now). It tags who matches today, not whoever matches later: for a group that keeps itself up to date, make a segment. These tags are ours, not Momence\'s, and nothing changes in Momence. An email address cannot be changed. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        people: z.array(z.string().max(320)).min(1).max(100).optional().describe('Their email addresses.'),
        segment: z.string().max(80).optional().describe('A segment by name or id.'),
        rules: z.object({
          sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
          tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
          withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
          joinedWithinDays: z.number().int().min(1).max(3650).optional(),
          joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
          clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
          notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
        }).optional(),
        addTags: z.array(z.string().min(1).max(60)).max(20).optional().describe('Kept in lower case.'),
        removeTags: z.array(z.string().min(1).max(60)).max(20).optional(),
        firstName: z.string().max(100).optional().describe('One person, admins only. Empty clears it.'),
        lastName: z.string().max(100).optional(),
        phone: z.string().max(40).optional(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.change', input);
      },
    }),
    propose_unsubscribe: areaTool({
      description:
        'Propose unsubscribing people from Pyre\'s newsletters and journeys, up to 20 at once, when they asked to stop ("Sam emailed to be taken off the list"). It cannot be undone from the dashboard. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        people: z.array(z.string().max(320)).min(1).max(20).describe('Their email addresses, from get_subscribers.'),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'subscriber.unsubscribe', input);
      },
    }),
    propose_new_segment: areaTool({
      description:
        'Propose a new segment of the mailing list (/admin/segments), which a newsletter can go to: everyone who matches ALL of its rules, kept up to date by itself, plus anyone added by hand. Give rules, people, or both. Read get_segments first for the tags and sources there are, and count the rules there. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        name: z.string().min(1).max(60),
        rules: z.object({
          sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
          tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
          withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
          joinedWithinDays: z.number().int().min(1).max(3650).optional(),
          joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
          clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
          notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
        }).optional(),
        people: z.array(z.string().max(320)).min(1).max(100).optional().describe('Emails of subscribers to add by hand.'),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.create', input);
      },
    }),
    propose_segment_change: areaTool({
      description:
        'Propose renaming a segment, changing its rules, or changing who is added to it by hand. rules replaces ALL of its rules: read get_segments and send them back with the change made. Removing someone by hand does not take out a person the rules match. Its rules and people cannot change while a newsletter is scheduled to it. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        segment: z.string().min(1).max(80).describe('Its name or id.'),
        name: z.string().min(1).max(60).optional(),
        rules: z.object({
          sources: z.array(z.string()).optional().describe('Joined through any of these (canChooseFrom.sources in get_segments).'),
          tags: z.array(z.string()).optional().describe("Has any of these tags, Momence's or the team's own."),
          withoutTags: z.array(z.string()).optional().describe('Has none of these tags.'),
          joinedWithinDays: z.number().int().min(1).max(3650).optional(),
          joinedBeforeDays: z.number().int().min(1).max(3650).optional().describe('Joined more than this many days ago.'),
          clickedWithinDays: z.number().int().min(1).max(3650).optional().describe('Clicked a link in any of our emails.'),
          notClickedWithinDays: z.number().int().min(1).max(3650).optional(),
        }).optional(),
        addPeople: z.array(z.string().max(320)).min(1).max(100).optional().describe('Emails of subscribers.'),
        removePeople: z.array(z.string().max(320)).min(1).max(100).optional(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.change', input);
      },
    }),
    propose_segment_removal: areaTool({
      description:
        'Propose deleting a segment. The people in it stay on the mailing list. Refused while a newsletter still needs it. Only for people with the Subscribers page. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        segment: z.string().min(1).max(80).describe('Its name or id.'),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'segment.remove', input);
      },
    }),
  },
};
