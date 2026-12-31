// How to build an artifact: the text of the knowledge role's `artifacts`
// skill (agent/skills/artifacts.ts), loaded with load_skill when a page is
// about to be written or changed, so the conversations that build none do not
// carry it. When to build one, and what to tell the person about it, stays in
// the prompt (./knowledge, "Artifacts").
//
// It describes the frame the integrations app draws a page in: the CSS, the
// classes and window.pyre are lib/pyre-agent/artifact-frame.ts there, printing
// is artifact-print.ts. Change them together.

import { ARTIFACT_SOURCES, ARTIFACT_WRITES } from '../knowledge/artifacts';

export const ARTIFACT_SKILL_DESCRIPTION =
  'How to build or change an artifact (a dashboard, document, report, plan, checklist, tracker or printable sheet): the page format, styles, live data sources, charts, checkboxes, changes made from the page, and printing. Load it before calling create_artifact, before update_artifact, and before read_artifact_data.';

const bullets = (entries: Record<string, string>) =>
  Object.entries(entries)
    .map(([name, about]) => `- \`${name}\`: ${about}`)
    .join('\n');

export const ARTIFACT_SKILL = `# Building an artifact

## Steps

1. Settle what the page is for and pick its kind: \`dashboard\` (numbers that
   update), \`document\` (something to read: a plan, a report, a checklist) or
   \`page\` (anything else: a calculator, a tracker, a sheet to fill in).
2. For live data, call \`read_artifact_data\` once for each source you will
   use, with the input the page will pass. Write the script against the
   fields that came back, never against a guess. Handle empty lists and null
   values.
3. Write the page and call \`create_artifact\`. To change one, read it with
   \`read_artifact\` unless you wrote it earlier in this conversation and it
   has not changed since, then call \`update_artifact\` with exact edits; send
   the whole html only when most of it changes.
4. You cannot see the page. Keep scripts simple and defensive, and check your
   own markup before you send it: closed tags, ids that match, no source or
   field name you did not see.

## The page

- \`html\` is the body: markup with \`<style>\` and \`<script>\` inline, no
  \`<html>\` or \`<head>\`.
- It runs in a sandboxed frame with no network at all: no fetch, no outside
  scripts, stylesheets, fonts or images. Inline SVG and \`data:\` images work.
  Everything it shows it carries, or reads through \`pyre.read\`. There is no
  storage, and \`alert\`, \`confirm\` and \`prompt\` do nothing.
- Write for a phone and a desk: no fixed widths. Let wide tables scroll
  inside a \`<div style="overflow-x:auto">\`.
- Start with one \`<h1>\` naming the page. Put what matters most first.
- Links to dashboard pages (\`/admin/...\`) open them; other links ask the
  viewer first.

## Look

The frame already has the dashboard's look: dark background, cream text, gold
accent. Use it rather than restyling the page.

- Colors, as CSS variables: \`--pyre-black\` (background), \`--pyre-creme\`
  (text), \`--pyre-gold\`, \`--pyre-muted-gold\`, \`--pyre-sage\`, \`--pyre-red\`,
  \`--pyre-blue\`, \`--muted\` (quiet text), \`--line\` (borders), \`--soft\`
  (panels).
- Always color through these variables, never with a hex or rgba value of
  your own: they turn dark on white when the page is printed.
- Classes: \`.grid\` (responsive tiles), \`.card\`, \`.stat\` with \`.label\`,
  \`.value\` and \`.delta\` inside, \`.up\`, \`.down\`, \`.gold\`, \`.muted\`, \`.pill\`,
  \`.row\`, \`.doc\` (a readable column for documents), \`td.num\` and \`th.num\`.

## Words: markdown

Write documents, plans and checklists as markdown, not hand-built markup. Put
it in \`<script type="text/markdown">...</script>\` anywhere in the html and it
is drawn in place.

- It has headings (# to ####), paragraphs, bold, italic, strikethrough,
  inline and fenced code, links, quotes, tables, bullet and numbered lists
  (nest with two spaces), and task lists.
- Start its lines at the left margin, and never write \`</script>\` inside it.
- A task list ("- [ ] Order towels", "- [x] Book the plumber") draws real
  checkboxes. The owner ticks them on the page and each tick is saved into
  the artifact itself as [x], for everyone it is shared with (who see the
  boxes but cannot tick them) and for you: \`read_artifact\` shows what is
  ticked, and \`update_artifact\` edits can add, reword, tick or clear tasks.
- Markup and markdown mix: several markdown blocks can sit between cards and
  charts.
- \`pyre.markdown(elementOrSelector, text)\` draws markdown a script built (from
  a read, say); checkboxes drawn that way are not saved.

## Scripts: window.pyre

- \`read(source, input)\` returns a promise of the data, and rejects with a
  plain message when the read is refused: show that message where the data
  would go.
- \`live(fn, { every: seconds })\` runs fn now, again on that interval (60 by
  default, 15 at least) and when the viewer presses Refresh. Put every read
  and its rendering inside it.
- \`chart(elementOrSelector, { type: "bar" | "line", labels, series: [{ name, values }], format: "number" | "currency" | "money" | "percent" })\`
  draws a chart; leave \`color\` out of a series to get the palette.
- \`format.number\`, \`format.currency\` (whole dollars), \`format.money\` (dollars
  and cents), \`format.percent\`, \`format.date\`.

A live tile and chart:

\`\`\`html
<h1>Stock to order</h1>
<div class="card stat"><div class="label">Low items</div><div class="value" id="low">…</div></div>
<script>
  pyre.live(async () => {
    const at = document.getElementById('low');
    try {
      const data = await pyre.read('inventory', {});
      // the fields read_artifact_data showed for this source
    } catch (error) {
      at.textContent = error.message;
    }
  });
</script>
\`\`\`

Text that came from a read goes in with \`textContent\`, not \`innerHTML\`.

## Data sources

Each source returns what the named tool returns for the same input.

${bullets(ARTIFACT_SOURCES)}

- Reads are made with the access of the person you are building it for (its
  owner), whoever looks at it later: everyone they share it with sees
  everything it shows.
- A page may read only the sources its own text names, so write each source
  name out as a plain string in the script, never built from parts.
- Read data live where it can change, so the page is current each time it is
  opened. What has no source (the web, a file they attached) is written into
  the page as of today, with the date on the page.

## Changing data from the page

\`pyre.write(kind, input)\` makes one change and returns a promise of
\`{ label, href, warning }\` once it is made, or rejects with a plain message
(refused, or "Cancelled" when the viewer said no): show that message next to
what they pressed. Use it for a view people work from: a task list whose cards
can be moved, re-dated, assigned or commented on (ids from the \`cards\` or
\`board\` source), a count sheet for the inventory.

- It runs as the person looking at the page, with their own access, not the
  owner's, so a change they could not make on the dashboard is refused. Unless
  their auto-approve covers that kind, they confirm each change in a box under
  the page first.
- Call it only from something the viewer presses, never on load or on a timer.
- Write each kind out as a plain string ("board_card.update"): a page may make
  only the kinds its own text names.
- After a change goes, \`live()\` renders run again, so read data inside
  \`live()\`.

Kinds, each taking the same input as the propose tool named (without
rationale):

${bullets(ARTIFACT_WRITES)}

## Printing and sending

Every artifact has a Print button, which opens a printable copy (its url with
\`/print\` on the end): black on white, with the live data read as it opens, and
the browser's Save as PDF for sending it to someone outside Pyre Agent. When
someone asks to print one or send it out, link that copy. You cannot print or
send it for them. Nothing extra is needed for a page to print well, but:

- Do not add a Print button of your own: there is one above every artifact. If
  they ask for one on the page, \`onclick="window.print()"\` opens the same copy.
- Color only through the variables above, and draw charts with \`pyre.chart\` or
  inline SVG, not a canvas, which keeps its dark-theme colors.
- Buttons are left off the paper, so never put words people need only on one.
  What is behind a tab or a closed \`<details>\` when they print is left off too.
- \`.no-print\` leaves something off the printable copy; \`.print-only\` shows it
  only there (a "Checked by" line, say).
- Table headings repeat on each page when they are in a \`<thead>\`. Start a new
  sheet with \`style="break-before:page"\`. For a wide table, add
  \`<style>@page{size:letter landscape}</style>\`.
- For a sheet to fill in by hand (a count sheet, a sign-off), use a table with
  empty cells and rows tall enough to write in (\`height:.36in\`), and lines for
  the name and the date.
`;
