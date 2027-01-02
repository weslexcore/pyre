// Guests, checklists, lost and found: an area of Pyre Agent's work, loaded as the `studio` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { type Area, areaTool, dateString, has, scopeOf } from './area';

const GUIDE = `- Checklists ("did anyone do the closing checklist last night", "what
  was skipped on Saturday's opening", "who ran the deep clean last") go to
  \`get_checklist_runs\` with the checklist in \`sop\` and the day in
  \`from\`/\`to\` ("last night" is yesterday's date). "Left unfinished"
  means the run was closed short; "not done" items were never touched,
  which is not the same as items someone chose to skip. No run found
  may mean none they can see, not none at all.
- Guests. "Who's in the 4pm", "is Maria coming today" go to
  \`get_guest_sessions\` with a \`time\` or \`guest\`; "who's still in",
  "whose time is up", "who hasn't arrived for the 6pm" to
  \`get_guest_checkins\`; "does John have notes", "what does Priya usually
  book" to \`get_guest_profile\` with only the \`include\` the question
  needs. Each roster is a live Momence call, so narrow first. If guest
  profiles are switched off, say so and answer who is booked from
  \`get_guest_checkins\` (\`view: "day"\` or a \`time\`). Talk about a
  guest only as far as the question needs, never list a whole roster's
  notes when one person was asked about, and never give, guess, or repeat
  a guest's contact details — send staff to the profile page.
- Lost property ("did anyone hand in a black water bottle", "what's
  unclaimed", "what goes to Furbish this week") goes to
  \`get_lost_found\`: \`query\` in the words a guest would use, and
  \`donateBy\` for the donation run. It gives a count of photos; when
  seeing one would settle it ("is this the one?"), get it with
  \`find_photos\`. Link the item.
`;

export const studio: Area = {
  description:
    'On the floor today: who is booked, checked in or due out, one guest\'s profile and notes, whether a checklist was done, lost and found.',
  available: (scope) => has(scope, 'guest_sessions', 'guest_checkins', 'guest_profile', 'checklist_runs', 'lost_found'),
  guide: GUIDE,
  tools: {
    get_guest_sessions: areaTool({
      description:
        "Who's coming (/admin/guests/sessions): the day's sessions with start and end (Eastern), booked count, and spots left; for the few sessions you narrow to, who is booked — name, checked in or not, profile summary, roster preferences, latest staff note. A bare day returns counts only: narrow with time, partOfDay, or session to get names, or guest to find which session someone is in. Never returns guest contact details. Needs guest profiles switched on (if they are off, use get_guest_checkins). For \"who's in the 4pm?\", \"how many are booked tomorrow morning?\", \"is Maria coming today?\", \"any first-timers in the 6pm?\" (detail).",
      inputSchema: z.object({
        date: z.string().max(10).optional().describe('YYYY-MM-DD, today, tomorrow, or yesterday (default today).'),
        time: z.string().max(12).optional().describe('A start time ("16:00", "4pm"); an hour alone matches that hour.'),
        partOfDay: z.enum(['morning', 'afternoon', 'evening']).optional(),
        session: z.string().max(80).optional().describe('Words from the class name, or a session id.'),
        guest: z.string().max(80).optional().describe('A guest name: only sessions they are booked on.'),
        roster: z.boolean().optional().describe('Load who is booked (default: only when 3 or fewer sessions match).'),
        detail: z.boolean().optional().describe('Add first visit, membership and visit count per guest (2 sessions at most).'),
        limit: z.number().int().min(1).max(60).optional().describe('Max sessions (default 30).'),
        guestLimit: z.number().int().min(1).max(80).optional().describe('Max guests per session (default 30).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'guest_sessions', input, ctx.abortSignal);
      },
    }),
    get_guest_checkins: areaTool({
      description:
        "Check Ins (/admin/guests/check-ins): who is checked in now and how their sessions are going — when they checked in, when their time ends, minutes left or over, which check-ins are due or overdue — and who has not arrived yet. Default: guests on the floor now (sessions from the last four hours and the next hour). For \"who's still in the sauna?\", \"whose time is up?\" (status attention), \"who's due their 15-minute check?\", \"has John checked in?\", \"who's still to arrive for the 6pm?\".",
      inputSchema: z.object({
        view: z.enum(['floor', 'current', 'next', 'day']).optional().describe('Default floor; day for a whole day.'),
        date: z.string().max(10).optional().describe('YYYY-MM-DD, today, tomorrow, or yesterday (implies view day).'),
        status: z
          .enum(['here', 'due', 'over', 'attention', 'waiting', 'earlier', 'all'])
          .optional()
          .describe('here = on the floor; attention = due or over; waiting = booked, not here yet; earlier = checked out or no-show.'),
        time: z.string().max(12).optional().describe('A session start time ("18:00", "6pm").'),
        partOfDay: z.enum(['morning', 'afternoon', 'evening']).optional(),
        session: z.string().max(80).optional().describe('Words from the class name, or a session id.'),
        guest: z.string().max(80).optional().describe('One guest by name.'),
        detail: z.boolean().optional().describe('Add their plan (member, pack, drop-in) and first-visit flag.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max guests (default 40).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'guest_checkins', input, ctx.abortSignal);
      },
    }),
    get_guest_profile: areaTool({
      description:
        "One guest's profile (/admin/guests): the staff summary, their answers to the profile questions (heat, scents…), staff notes, and from Momence their visit history, habits, upcoming bookings, and what they are on. Give a name; when several guests match you get a short list — call again with memberId. Use include to fetch only what was asked (notes alone makes no Momence call). Never returns contact details. Needs guest profiles switched on. For \"does Maria have any notes?\", \"what does John usually book?\", \"is Sam a member?\", \"when is Priya next in?\".",
      inputSchema: z.object({
        name: z.string().min(2).max(80).optional().describe('The guest name to look up.'),
        memberId: z.string().max(20).optional().describe('Open this guest directly (from a match list or another read).'),
        include: z
          .array(z.enum(['preferences', 'notes', 'visits', 'purchases']))
          .max(4)
          .optional()
          .describe('What to fetch (default all four).'),
        notesLimit: z.number().int().min(1).max(50).optional().describe('Max notes (default 10).'),
        limit: z.number().int().min(1).max(20).optional().describe('Max matches when the name is ambiguous (default 8).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'guest_profile', input, ctx.abortSignal);
      },
    }),
    get_checklist_runs: areaTool({
      description:
        'The SOP checklist-run log (/admin/sops/runs): who ran which checklist (opening, closing, deep clean…), when, whether it was completed, left unfinished or is still open, and which items were skipped or never done — only for checklists the asker may read. Default: the last 7 days (today only for status "open"; the last 90 days when a checklist is named). The list already names skipped and missed items; ask for detail or one run id only when the item-by-item record (who checked each item, when) is needed. For "did anyone do the closing checklist last night?", "what was skipped on Saturday\'s opening?", "who ran the deep clean last?", "anything open right now?".',
      inputSchema: z.object({
        sop: z
          .string()
          .max(80)
          .optional()
          .describe('The checklist: its slug or words from its title ("closing", "deep clean").'),
        from: dateString.optional().describe('Earliest run date (Eastern), inclusive.'),
        to: dateString.optional().describe('Latest run date (Eastern), inclusive.'),
        status: z
          .enum(['all', 'open', 'completed', 'unfinished', 'finished'])
          .optional()
          .describe('open = still running; completed; unfinished = closed short; finished = completed or unfinished. Default all.'),
        person: z
          .string()
          .max(100)
          .optional()
          .describe('"me" or a name: runs they started, ended, or checked items in.'),
        gaps: z.boolean().optional().describe('Only runs where something was skipped or left undone.'),
        detail: z.boolean().optional().describe('Add the item-by-item record to each run (few runs).'),
        id: z.string().max(40).optional().describe('One run in full, by id.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max runs (default 20; 3 with detail).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'checklist_runs', input, ctx.abortSignal);
      },
    }),
    get_lost_found: areaTool({
      description:
        'The Lost & Found log (/admin/lost-found): items guests left behind, where each is kept, whose it is if known, how many photos it has, whether guests from the sessions it was found after were emailed and what they answered, and its status (unclaimed, claimed, picked up, due for donation, donated to Furbish Thrift after 30 days, discarded). A list gives one line per item with its link; pass id (uuid or LF- case number) for one item in full with who was asked and its history. Default: items still on hand (everything when searching by words). For "did anyone turn in a black water bottle?", "what\'s still unclaimed?", "what goes to Furbish this week?" (donateBy: the end of the week).',
      inputSchema: z.object({
        query: z.string().max(100).optional().describe('What the guest would call it ("black bottle", "ring").'),
        status: z
          .string()
          .max(30)
          .optional()
          .describe('on_hand (default), claims, closed, all, or one of unclaimed, claim_pending, claimed, due_for_donation, picked_up, donated, discarded.'),
        from: dateString.optional().describe('Earliest found date, inclusive.'),
        to: dateString.optional().describe('Latest found date, inclusive.'),
        donateBy: dateString.optional().describe('Items whose 30-day donation date falls on or before this day.'),
        asked: z.enum(['asked', 'not_asked', 'any']).optional().describe('Whether any guest was emailed about it.'),
        id: z.string().max(60).optional().describe('One item in full: its id or LF- case number.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max items (default 25).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'lost_found', input, ctx.abortSignal);
      },
    }),
  },
};
