# Writing tests

Which kind of test to write, and how to write a browser test that runs the
same way every time. The suites themselves (config, fixtures, mock servers,
the test database) are described in `packages/e2e-utils/README.md`.

An e2e test costs seconds on three devices on every PR, for ever. It earns
that when it would catch a break no cheaper test can. A test that fails for
any reason but a broken app costs more than it gives, so we don't keep those.

## 1. Pick the cheapest test that can fail

Ask what would have to break, then take the first row that would notice.

| What could break | Test | Where |
| --- | --- | --- |
| A rule with a few cases (what a label says, who gets an email) | Unit test | `*.test.ts` next to the code |
| A rule that must hold for **every** input (never leaves nobody with access, nothing lost or counted twice, order doesn't matter, parse then format gives it back) | Property test (`fast-check`) | `*.test.ts` next to the code |
| Whether a component shows the right thing for its props | Unit test (`renderToStaticMarkup`) | `*.test.tsx` next to it |
| What a module does when a service fails, answers late or says no | Unit test with the service mocked | `*.test.ts` |
| Who may call an admin endpoint | Nothing to write, unless the endpoint is for staff | `apps/integrations/e2e/api-access.spec.ts` finds every route, and expects a refusal unless the endpoint is on one of its lists |
| Whether a record staff add, change or remove is really saved | One entry in a list | `apps/integrations/e2e/saves.spec.ts` |
| Whether an admin page opens without errors | Nothing to write | `admin-smoke.spec.ts` finds every page by itself |
| Pieces working together: the browser, the route, the database, the next person's screen | **E2E test** | `apps/<app>/e2e/*.spec.ts` |

If a rule is buried in a route or a component, move it to a pure function and
test that. `src/lib/staff/access-guards.ts` came out of the route behind the
People page this way, and its property test covers every combination of roster and change.

### An e2e test is worth writing when all of these are true

- [ ] It follows something a person does from start to finish, and **losing it would matter**: they can't book, sign in, get paid, or see their shift.
- [ ] It crosses a boundary a unit test can't: page to server to database, or one person's action to another person's screen.
- [ ] No existing test already goes through it. Extend that one instead.
- [ ] You can name the change to the code that would make it fail.

### Anything that saves

The easiest break to miss is a form that looks right and saves nothing. So
every endpoint that saves something has to be used by at least one e2e test.
The test server notes each one as it answers, and after the suite CI compares
them with the routes in the code (`yarn workspace @pyre/integrations
e2e:saves`, after a full `test:e2e`). A new endpoint that no test uses fails
the job.

Usually the fix is one entry in `saves.spec.ts`: what to add, what to change,
and what the database should then say. If a test really can't reach it, put it
in the app's `e2e/untested-saves.json` with the reason. The ones there marked
"No test yet" are gaps: take one out when you work near it.

This shows an endpoint works at all, not that its rules are right. Those still
get unit tests.

### Don't write an e2e test for

- Each value of a list, each error message, each validation rule. One e2e test shows the form reports *an* error; a unit test covers the rest.
- Copy, colours, layout, or which elements are on the page.
- A third party's behaviour. The mock would only be agreeing with itself.
- Something you'd have to keep in step by hand, like a list of every job or page. Find them from the code, or don't check it.

## 2. Property tests

State what is always true and let `fast-check` look for a counter-example. It
prints the smallest input that breaks the rule, and a seed to replay it.

```ts
it('no allowed removal leaves the dashboard without an admin', () => {
  fc.assert(
    fc.property(roster, fc.nat(), (rows, pick) => {
      const row = rows[pick % rows.length];
      fc.pre(removalProblem(rows, row, false) === null);
      expect(rows.filter((r) => r !== row).some((r) => r.is_admin)).toBe(true);
    })
  );
});
```

Don't write the expected answer by repeating the code under test. If you can't
say the rule any other way, use a few worked examples instead. When it finds a
bug, keep the case it printed as an ordinary test.

## 3. Never flaky

These are how browser tests become flaky. `yarn e2e:check` refuses the
ones marked *(checked)*, and CI runs it on every PR.

| Don't | Do |
| --- | --- |
| Wait a fixed time, or for the network to go quiet *(checked)* | Wait for the thing itself: `await expect(locator)…`, `expect.poll(() => row())`, or `page.waitForResponse(…)` set up **before** the click |
| Sit through a timer or delay in the app | Move the clock: `page.clock.install()`, then `page.clock.fastForward(…)` |
| Start something on a timer in the test (sound two seconds after loading) | Start it when the test is ready for it (`say(page)` in `pyre-agent-voice.spec.ts`) |
| Click or type right after `page.goto` | `open(page, path)` or `clickAndHydrate(…)`: before React takes over, input is lost |
| Wait a while and check that nothing happened | Do the real thing next and check that **only that** happened. A broken page does nothing too (`signup.spec.ts`, "holds back a bot") |
| Retry a block (`toPass`) or a spec (`retries`) *(checked)* | Find the one step that is unreliable |
| Read the database straight after a click | `expect.poll` it: screens update before the save lands |
| Use fixed names, count all rows, or clear a table | `uniqueTag` / `uniqueEmail`, look only at your own rows, delete them in `finally` or a fixture. Your local database is kept between runs (`e2e:supabase:reset` starts it over), so what a test leaves behind breaks a later one |
| Sign in as a shared person to change who they are, or read their sign-in email | The `person` fixture: somebody on staff who is only this test's (`e2e/test.ts`) |
| Change something there is only one of | Give the test a record of its own. If it can't have one, `takeTurn` (`e2e/take-turns.ts`) |
| Delete a test's data while its page is still open and asking for it | Close the page first (the `marker` fixture does) |
| Click in a list other tests add to: rows move between press and release, and the click is lost | Filter the page to your own rows first (`guests-checkins.spec.ts` shows its own session) |
| Change a setting other tests read | Set it in `auth.setup.ts`, or leave it to a unit test |
| Look for a message that goes away by itself ("Copied!") | Stop the clock first (`events.spec.ts`), or have the page watch for it from before the click (`pyre-agent-voice.spec.ts`) |
| Count animation frames, or time how long something took | Listen for what the browser reports: `transitionrun`, `animation.finished` (`pyre-agent-steps-aside.spec.ts`) |
| Depend on something that ends on a date (an offer, an announcement) | `page.clock.setFixedTime(…)` from the date itself (`announcement.spec.ts`) |
| Write a mock list that ignores `page` | Page it: the app asks until a page comes back short, and never stops |
| Use today's date on the schedule | The `days` fixture: each running test has a week of its own |
| Make a mock fail for everyone | Limit it to this test's request with `bodyIncludes` |
| Raise a timeout until it passes | Find out what is slow |

Where it runs:

- Three devices by default (desktop Chrome, Pixel, iPhone's Safari). Tag it `DESKTOP_ONLY_TAG` if it doesn't open a page, or if the device can't change the outcome.
- Against the production build. `E2E_DEV=1` uses the dev server, which is quicker while writing. A test isn't done until it passes on the build.

## 4. Before you merge

1. **See it fail.** Break the code it protects (delete the check, flip the condition), run it, and put the code back. If it still passes, it isn't testing that.
2. **Repeat it.** `yarn workspace @pyre/integrations e2e:stress e2e/boards.spec.ts` runs it 20 times on each device with no retries. One failure is a failure.
3. `yarn e2e:check`.
4. If you added an endpoint that saves something: the whole suite, then `yarn workspace @pyre/integrations e2e:saves`.

CI repeats every spec a PR adds or changes three more times on each device.

## 5. When a test flakes

CI runs a failed test once more, only to tell flaky from broken and to record a
trace. **A test that needed the second go fails the job.**

A flake is a bug. Often it is in the app: something a person on a slow phone
would hit too. Tracing flakes in these suites found that

- two questions queued for Pyre Agent were sent at once, and the second showed the first one's answer;
- an artifact stayed blank for good when the page was busy as it loaded;
- a task opened right after being added closed itself;
- a question queued as an answer ended was sent twice;
- a tap on a task just added was lost as its save landed, because the row was replaced;
- things moved out from under a tap: guests on Check Ins at every refresh, bookings on the account page as the cards above them loaded, and every public page when the announcement opened.

**A click that did nothing** (the click passes, and what it opens never shows)
is nearly always that last one: something above it changed height. Reserve the
space in the app, or show the part people press once what is above it is in.

So:

1. Open the trace from the uploaded report (`yarn playwright show-trace <zip>`).
2. Reproduce it with `e2e:stress`. More workers (`-- --workers=8`) make the machine slower and races likelier.
3. Say what the race is before changing anything. If a person could hit it, fix the app. If only the test could, fix the test.
4. Can't find it? Open an issue with the trace. If the test flakes again and the cause is still unknown, delete it. Don't skip it, retry it or raise its timeout.

Delete a test, too, when it has never failed for a real reason and a cheaper
one covers the rule, or when its failures are always answered by editing the
test.
