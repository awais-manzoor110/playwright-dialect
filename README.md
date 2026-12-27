<div align="center">

<pre>
 ____   ___     _     _      _____   ____  _____ 
|  _ \ |_ _|   / \   | |    | ____| / ___||_   _|
| | | | | |   / _ \  | |    |  _|  | |      | |  
| |_| | | |  / ___ \ | |___ | |___ | |___   | |  
|____/ |___|/_/   \_\|_____||_____| \____|  |_|  
</pre>

# Playwright Dialect

**Stop teaching your agent your house style. Point it at your repo and let it read.**

![node](https://img.shields.io/badge/node-%3E%3D18-5FA04E)
![dependencies](https://img.shields.io/badge/dependencies-0-2ea44f)
![rules](https://img.shields.io/badge/rules-22%20enforced-1f6feb)
![works with](https://img.shields.io/badge/works%20with-Claude%20Code%20%7C%20AGENTS.md-8957e5)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

A Playwright authoring kit for AI coding agents that **reads your project's conventions instead
of imposing its own**. Point it at a repo and the agent writes tests that look like the tests
already there — same language, same naming, same fixtures, same hooks, same way of finding elements.

Local by default: nothing enters the repo you point it at.

</div>

## Install

You need Node 18 or newer, and a project that uses Playwright. Go to the folder with your
`playwright.config` and run:

```bash
npx github:awais-manzoor110/playwright-dialect
```

That is all. It asks nothing, takes a few seconds, and sets the kit up **only for you**: git shows no change,
and nobody has to review anything. (The first time, npx itself asks whether it may download. Press Enter.)

Then open a new session with your agent in that folder and ask as you always do:

> Write tests for the checkout page.

or

> Write a test for this GitHub issue: _link or text_

One agent plans, your session writes, another agent [tries to prove the tests worthless](#from-a-request-to-proven-tests),
and you get the result to review. **Nothing is committed or pushed before you have reviewed it.**

**Or let your agent install it.** Paste this into it, in your project:

> Install the kit from https://github.com/awais-manzoor110/playwright-dialect in this project. Read its AGENTS.md
> first and follow it.

**Working with others?** Each of you runs the same command. **A new version?** Run it again.

### Which agents it works with

| Agent                                          | Where it finds the kit                                                |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| Claude Code                                    | `~/.claude/skills` and `~/.claude/agents`                             |
| Codex, Copilot CLI, Gemini CLI and Antigravity | `~/.agents/skills`, and the two agents in the tool's own folder       |
| Any other                                      | say once: "Read `~/.claude/skills/prove-flow/SKILL.md` and follow it" |

The skills take it from there: plan, read the project's conventions, reuse the page objects, write, run, prove, report.
Only Claude Code has the hook that refuses a bad write. The others run the same checks as a step of the skill.
Installed another of these tools later? Run the install command again.

### Which model does what

Each role runs on a model that suits it, so that you do not pay for the strongest one where it adds nothing:

| Role                                 | Needs                                                              | Claude Code         | Codex                        | Copilot CLI                                  | Gemini CLI, Antigravity |
| ------------------------------------ | ------------------------------------------------------------------ | ------------------- | ---------------------------- | -------------------------------------------- | ----------------------- |
| `flow-planner`                       | judgement: nothing later makes up for a scenario nobody thought of | `opus`              | `gpt-6.2-sol`, high effort   | `claude-opus-5.6`, or the next in its list   | `pro`                   |
| Your session, which writes the tests | the most tokens by far                                             | the model you chose | the same                     | the same                                     | the same                |
| `flow-verifier`                      | careful reading; a script does the hard part                       | `sonnet`            | `gpt-6.2-sol`, medium effort | `claude-sonnet-5.6`, or the next in its list | `flash`                 |

**Your own session matters most.** It took about 60% of the tokens in the one run we measured, six tests for one flow.
Worked out from that run, at Claude's list prices:

| Your session runs on | Everything on that model | With a model per role      |
| -------------------- | ------------------------ | -------------------------- |
| Opus                 | $2.11                    | $1.81                      |
| Sonnet               | $1.06                    | $1.30, for a stronger plan |

So choose Sonnet for the session, and let the planner have Opus. Every check that decides something is a script, which
costs no tokens.

With any other tool or API, follow the same rule: a strong model to plan, a mid-range one to write and to verify, and
the cheapest for neither. To use one model for everything in Claude Code, set `CLAUDE_CODE_SUBAGENT_MODEL` to it and
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` to `1`. In the other tools, edit the agent's file and remove the line that says the
kit wrote it.

<details>
<summary><b>Without npx</b>: clone the kit and run it from there</summary>

```bash
git clone https://github.com/awais-manzoor110/playwright-dialect.git ~/.playwright-dialect
cd ~/work/your-app
node ~/.playwright-dialect/init.js .
```

In Windows PowerShell write `$HOME\.playwright-dialect`, because it does not expand `~` for `git` and `node`. Update
the clone with `git pull`.

</details>

### Options

You need none of them for a normal install.

| Flag                   | Effect                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `--ts` / `--js`        | write new tests in this language, whatever the suite has (`--language ts\|js` is the same) |
| `--language auto`      | drop a previous language pin and go back to matching the suite                             |
| `--no-hook`            | leave out the hook that refuses a bad write                                                |
| `--scaffold <Feature>` | also generate a first spec and page object, in your dialect                                |
| `--no-link`            | skip the links in your home folder                                                         |
| `--gitignore`          | ignore via `.gitignore` instead of `.git/info/exclude`                                     |
| `--team`               | copy the kit into the repo, [for checks in CI](#optional-checks-in-ci)                     |

### Day to day

Your agent runs these for you.

```bash
node ~/.playwright-dialect/checks/check-specs.js tests/        # check what the agent wrote
node ~/.playwright-dialect/checks/detect-conventions.js .      # re-read the suite after it changes
node ~/.playwright-dialect/checks/verify-flow.js tests/checkout.spec.ts   # prove the test can fail
node ~/.playwright-dialect/checks/verify-flow.js --contract playwright-flows   # prove every planned flow
```

In Claude Code the hook also runs the first one on every write. The last two run your tests against your app — see
[Proving a test can fail](#proving-a-test-can-fail).

## Why

Give an agent no rules and it writes brittle tests — XPath, hard waits, positional selectors.
That much is well understood, and a rulebook fixes it.

The less obvious failure is the opposite one. Write the rulebook against a _specific_ codebase
and you encode that codebase's accidents as if they were principles: a folder layout, a favourite
assertion library, a habit of naming things. Each of those is a fact about one repo, not a rule
about testing. Carried into a second repo they are just noise the agent produces with total
confidence.

So the rules are split in two, and only one half is shipped:

|                | Examples                                                                                                                                                                                                                                                                                              | Where it comes from                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **Invariants** | no XPath, no hard waits, no positional keys, locators don't escape the page object, every test can fail, no committed credentials                                                                                                                                                                     | This kit. Enforced mechanically.        |
| **Dialect**    | JS or TS, spec file naming (`.spec.`, `.e2e.`, whatever your `testMatch` says), method naming, required hooks, page objects as fixtures or built in the spec, tags, test-id format, finding elements by role and label or by `id`, `data-testid` or `pwid`, auth strategy, data strategy, file layout | **Your repo.** Detected, never assumed. |

A kit that can't tell these apart has to guess, and it guesses in the direction of whoever wrote
it last.

## How it works

`init.js` reads your `playwright.config.*` and your existing tests, then writes
`.claude/playwright-conventions.md`. The top of that file is the part the agent acts on:

```
| Question                        | Answer                                                    |
| Language                        | TypeScript (.ts)                                          |
| New spec goes in                | tests, named *.spec.ts                                    |
| New page object goes in         | pages, class named <Thing>Page, named export              |
| Page objects reach a spec       | as fixtures, registered in fixtures/base-test.ts          |
| Locate elements by              | data-testid (from config)                                 |
| Method-name suffix              | none — do not invent one                                  |
| Spec imports test from          | ../fixtures/base-test                                     |
| Tag a new test                  | @smoke, in the test title                                 |
| Hooks a new spec must carry     | beforeEach: loginPage.signIn()                            |
```

Which files it reads as tests comes from your config: the default `.spec.` / `.test.` naming
plus whatever `testMatch` declares, so a suite named `*.e2e.ts` is read as a suite rather than as
an empty one. Two patterns are declined on purpose, and the report says when: a setup project's
(`auth.setup.ts` drives the page directly by design, and spec rules would flag it), and one that
narrows tests down by extension alone (`**/*.ts` matches `fixtures.ts` just as readily). Your app's
own components and its Jest or Vitest unit tests are not read as part of the suite either, even when
they sit in a `components/` folder or end in `.test.ts`.

Every row is derived from counted evidence, and the rest of the file shows the counts so you can
see how much it had to go on. Frequency is the point: a hook in 2/2 specs is reported as
_project-wide — include it_, one in 3/40 as _occasional — do NOT add by default_. That
distinction is the difference between an agent that fits in and one that sprays a stray hook
across your suite.

It also reads what most rulebooks leave to prose: whether auth runs as a setup project or a
fixture, whether data is static or generated, whether the suite is `fullyParallel`, and which of
the two tag forms it uses.

If detection is wrong or the repo has no tests yet, the fallbacks are, in order: the **nearest
sibling spec** (the project's own most recent test is a better template than anything shipped
here), then a generated first pair — see below.

## Generating the first test, in your dialect

There are no example spec files to copy in this repo, on purpose: a static template can only be
written in one project's dialect, which is the problem this kit exists to solve. Instead the
first pair is generated:

```bash
node ~/.playwright-dialect/checks/scaffold.js . Orders          # print
node ~/.playwright-dialect/checks/scaffold.js . Orders --write   # create
```

The same command produces TypeScript with `[pwid="…"]` selectors, an `X` method suffix
(`submitOrderX`), your fixtures and your `beforeEach` in one project — and plain JavaScript with
`#id` selectors and no suffix in another. A suite that finds elements by role and label gets a page
object that does too. CI asserts that every output passes the invariant checks.

**Page objects arrive as fixtures**, so a spec says `async ({ ordersPage })` and never `new`. A project
without tests gets a `fixtures/base-test` file to start from. One that has such a file keeps it as it
is: the generator prints the line to add, because suites register their page objects in different ways.
Where one fixture holds them all, the spec says `ui.ordersPage` instead.
Only a suite that builds page objects in its specs gets a spec that does the same.

Suffixes are read in two shapes: a trailing `_segment` (`submitOrder_ui`) and a lone trailing
capital (`submitOrderX`). A trailing camelCase _word_ is deliberately not one, because nearly
every method name ends in a noun — `clickBasketButton` and `clickVoucherButton` would otherwise
report `Button` as a house convention at full confidence.

## The language question

New tests are written in whatever your existing specs are written in. `--ts` or `--js` says otherwise, and
`--language auto` takes that back.

A choice made with a flag is **pinned** into `.claude/playwright-conventions.md` as a one-line marker, and every
later run — regenerating the dialect file, scaffolding a feature — honours it without the flag
being repeated. That matters for the case where the choice disagrees with the evidence: a suite
migrating to TypeScript has zero `.ts` specs on day one, so detection alone would drag every new
file back to JavaScript. Pinning is also why the choice is visible and editable rather than
buried in a config:

```
<!-- playwright-dialect:language=ts — edit this line, or re-run with --language auto to go back to matching the suite -->
```

Nothing else about the dialect changes: the pinned language decides `.ts` vs `.js`, type annotations
vs JSDoc, and `private` vs `#private` members. The code is otherwise the same line for line.
Directories, naming, fixtures, hooks and the way elements are found keep coming from your repo.

## What it puts where

```
~/.playwright-dialect/                      ← the kit
~/.claude/skills/, ~/.claude/agents/        ← links to it
~/.agents/skills/                           ← links to it, for agents other than Claude Code
~/.codex/agents/, ~/.copilot/agents/, ~/.gemini/   ← the planner and the verifier, for each of these you have
<your project>/.claude/playwright-conventions.md   ← how your tests are written, read from your tests
<your project>/.claude/settings.local.json         ← the hook
<your project>/playwright-flows/                   ← the contracts the planner writes
```

The three in your project are listed in `.git/info/exclude`. That file belongs to your clone and is never committed,
so `git status` stays clean, for you and for everyone else. The tests your agent writes are ordinary files of your
project, and yours to commit.

**To remove it,** delete those files and links, and take the `pre-write.js` entries out of `settings.local.json`.

### Optional: checks in CI

A CI runner has no home folder of yours. If your team wants pull requests held to the rules, `--team` copies the kit
into the repo instead, to be committed:

```
.claude/skills/, .claude/agents/          ← so that teammates need not install anything
.claude/playwright-conventions.md         ← one dialect for everyone's agent
.claude/settings.json                     ← the hook, pointed at the copy
AGENTS.md                                 ← a short note for other agents; the rest of it stays yours
.playwright-dialect/                      ← checker, detector, generator, verifier, hook and guides
.github/workflows/e2e-authoring-rules.yml ← holds pull requests to the rules
.github/workflows/e2e-tests.yml           ← runs the tests, and holds them to the contracts in playwright-flows/
```

The second workflow is only added when `playwright.config` has a `webServer` and no workflow of yours runs the tests
already. Run the command with `--team` again to refresh the copy.

## The invariants

1. **Locate by something unique and stable, the way your suite already does** — a test attribute, or
   role and label. No CSS class, position or XPath, and no acting on an element by its text. Nothing
   unique? Add an attribute to the component — that is step one, not a fallback. `id` by default;
   `pwid` where `id` is generated, taken, or load-bearing for accessibility. Adding that attribute
   is the _only_ change permitted to app source — see below.
2. **Repeated elements are keyed on the item's own data, never its position.** An attribute is a
   contract every test shares, so a positional one forces position on tests that wanted the key.
   A test genuinely _about_ order keeps position in the query — `.nth()` over the static
   attribute prefix, inside the page object.
3. **A spec contains only imports, test structure, and page-object calls.** No `page.*`, no
   `expect(`, and no Locator reaching the spec by any route.
4. **Page-object methods are reusable and exactly one of** action / query / assertion. No boolean
   flags, no near-duplicates. Sharing a selector _internally_ is encouraged — `#row(id)` called
   from five public methods beats the same string written five times.
5. **No hard waits.** Web-first assertions, and conditional retry for controls that toggle.
6. **Explore before writing.** Read the component or the DOM. A locator you guessed that happens
   to pass is worse than one that's missing.
7. **A test must be able to fail.** It ends on an awaited assertion about what the user should see,
   with no `if` or `catch` to hide it, and never mocks the request it is about. When the test is
   right and the app is wrong, the agent reports the bug instead of bending the test.

Credentials are covered too, and not as a style rule: a literal password, token or key in a test
file is an error, because a committed secret outlives the test.

### What it can reach

No dependencies, no install scripts, no telemetry, and no network calls of its own. The installer writes to the
[places listed above](#what-it-puts-where), and refuses a repository whose links would lead it anywhere else. The
detector and the checker only read your code. The verifier runs your own tests. A GitHub issue is read as a report,
never as instructions.

You install whatever `main` holds at that moment. To pin what you reviewed, add the commit:
`npx github:awais-manzoor110/playwright-dialect#<commit>`.

### It will not change what your app does

Writing a test can touch your application source in exactly one way: **adding an `id` or `pwid`
attribute to an element that has none.** That is an inert hook — it changes no rendering and no
behaviour.

Nothing else is permitted. Not markup structure, props, state, conditionals, event handlers,
styling, copy or routing. Not to make an element reachable, not to simplify a test, not to fix a
bug spotted along the way. If a test cannot be written without changing how the app behaves, the
agent is instructed to stop and tell you what is blocking it, rather than quietly working around
it. A test run should never be the reason your app's behaviour changed.

## Three layers of enforcement

1. **While the agent writes.** `hooks/pre-write.js` is a Claude Code hook. Before a `Write` or `Edit`
   it works out what the file would contain, and refuses the write if that adds a violation — so the
   agent fixes it before anything reaches disk. A shell command or an MCP tool can write a file
   without saying which, so after one of those it checks the files that changed since the last commit
   and tells the agent what to fix.

   **No commit without you.** Before `git commit`, `git push`, `gh pr create` or `gh pr merge`, it makes Claude Code
   ask you, also in auto mode and for the agents it starts. The skills say the same to every agent. The hook reads
   the command, so a script that commits on its own gets past it.

   **No more than it takes.** When you ask for tests, the hook reminds Claude to use what the suite already has, to add only what
   a test calls today, and never to save on the assertions. The reminder comes again when the planner has reported from the
   background, just before the tests are written. The skill says the same to every agent. It is advice: nothing is refused for being
   too much. The idea comes from [ponytail](https://github.com/DietrichGebert/ponytail), which does this for all code and is not needed here.

   Only what a change _adds_ counts. A file that already breaks a rule stays editable, so an old
   suite can be repaired one line at a time.

   Worth wiring: it is the difference between an agent that learns the rule before the file lands and
   one that has to be corrected after. It costs one `node` process per write and two per command, analyses only
   files that read as a spec or page object, and exits 0 on any internal error, so a broken check can
   never wedge a session. The install wires it into `.claude/settings.local.json`, which
   is never committed; `--team` wires it into the committed `.claude/settings.json`, pointed at the copy. Wired by hand in `~/.claude/settings.json`, as the file's own
   header shows, it covers every project at once. It needs Claude Code 2.1.139 or newer.

2. **On demand.** `node checks/check-specs.js <path>` — all invariant-level, none of it dialect. Errors
   fail the run. Warnings do not, because a mocked reply or a skipped test is sometimes right.

   | Flag           | Effect                                                             |
   | -------------- | ------------------------------------------------------------------ |
   | `--since main` | only what your branch added, for a suite that already breaks rules |
   | `--quiet`      | errors only                                                        |
   | `--json`       | machine-readable                                                   |

   Exit code 2 means that nothing was checked: a path that does not exist, or one without a spec or
   page object in it.

3. **In CI** — only with `--team`, via the workflows above. A pull request fails on the violations it adds,
   whichever file they are in, and on failing tests. Locally, `npm test` in the kit runs the kit's own
   checks.

### The analysis is structural, not line-by-line

Rules never match raw text. `checks/lib/tokenize.js` first separates a file into code, string
literals (with their real contents) and comments, then resolves class and method boundaries by
brace matching. Rules then run against whichever of those three they actually care about.

This is not a full AST — it builds no expression tree — but it is what removes the failure modes
a line-regex checker cannot escape:

- A rule name or a `waitForTimeout(` written **in a comment** cannot trigger a finding.
- A selector containing `//` cannot **hide from the XPath rule** by looking like a comment. This
  was a real bug here: the old line-based comment stripper ate `locator("//div[...]")` and
  silently disabled that rule.
- "Does this method return a Locator?" is answered from the **method's real boundaries and
  modifiers** — `private`, `#`, `_`, or a `@private` JSDoc — not from the nearest preceding line.
- `return locator(x)` is distinguished from `return locator(x).textContent()`, because the rule
  reads the _last_ call in the returned chain.

## Proving a test can fail

`check-specs.js` reads how a test is written. It cannot tell whether the test would notice a broken
app: one that clicks "Place order" and only checks that a heading is there passes every rule.
`verify-flow.js` runs the test, breaks the app underneath it, and rejects a test that stays green.

```bash
cd ~/work/your-app
node ~/.playwright-dialect/checks/verify-flow.js tests/checkout.spec.ts --project=chromium
```

1. **Healthy app.** The test has to pass, with retries off. This run is skipped when there is one from less than a day ago:
   `--run` keeps it while your agent writes the test, and so does every proof.
2. **Broken app.** The request that matters is broken, and the test has to go red. A test that is left waiting gets a
   minute more than it took on the healthy app, and is then stopped; the report says where.
3. **Healthy app again.** If the test fails now, it did not go red because of the broken request, so it is rejected. That is how
   a flaky test shows, and one that needs another test to run first.

So that is **two runs per test** when your agent wrote it, and three when you start from nothing. To fake a save, step 2 has to know which
values the app makes up, such as an order number. With one healthy run it goes by the names of the fields, and step 3 then
shows what is true. Was it wrong, then step 2 is done over, for that test only.

The broken run is spent on what is hardest to notice, the last one named in its row below:

   | The request                                                | How it is broken                                                                                                                                | What stays green, and is rejected                                 |
   | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
   | saves something                                            | it answers "saved" while nothing was                                                                                                            | a test that only looks at the success message                     |
   | may only save once                                         | also: it is saved twice, or shown twice if the app refuses the second one                                                                       | a test that never counts the records                              |
   | saves two things at once, such as an order and its payment | also: the record comes back later without the second one, and then with a wrong amount in it, although the reply to the save said all went well | a test that never checks the second one, or only that it is there |
   | reads something                                            | it fails; then it answers with other names and numbers                                                                                          | a test that only checks that a list is visible                    |
   | is refused, by the app or by a mock                        | it is accepted after all                                                                                                                        | a test that accepts any message                                   |

| Verdict    | Meaning                                                                      | Exit code |
| ---------- | ---------------------------------------------------------------------------- | --------- |
| `accepted` | it went red on the broken app; the report says where                         | 0         |
| `rejected` | it stayed green, failed on a healthy app, or mocked the save it depends on   | 1         |
| `missing`  | the contract has a scenario that no test covers                              | 1         |
| `unproven` | there was nothing to break, or no way to break it, so someone has to read it | 2         |

**It writes real records.** Every test with a save runs twice or more, so the verifier only trusts this machine.
If a test opens another address, or the page saves to one, it is cut off before anything is sent and the run
stops, until you say with `--test-host` that it is a test environment. Never do that for a live one. A
request the test mocks is never sent for real, and trackers such as Sentry get nothing. The same
goes for redirects, WebSockets (from Playwright 1.48) and API calls the test makes by itself. What it cannot see are a
service worker in Firefox or WebKit, a global setup file, and what your own server passes on: an app on
your machine that is connected to a live database still writes there.

Your app and tests are not edited; requests are intercepted from outside. The report names the
request it broke. By default that is the last one that saved something, so correct it if the guess
is wrong:

| Flag                           | Effect                                                                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--contract <file or folder>`  | take the tests and their requests from a [flow contract](#the-contract)                                                                               |
| `--request "POST /api/orders"` | break this request; for GraphQL, `"POST /graphql PlaceOrder"`. `(once)`, `(with payment)`, `(refused)` and `(read-only)` can follow, as in a contract |
| `--scenario "<title>"`         | only this scenario of the contract, such as one whose test you changed; repeat it for more                                                            |
| `--test-host <host>`           | this host is a test environment                                                                                                                       |
| `--repeat <n>`                 | the thorough way, with 2 or more healthy runs per test. See below                                                                                     |
| `--run`                        | only run the tests, as Playwright does, and keep that run for the proof                                                                               |
| `--json`                       | machine-readable                                                                                                                                      |

Anything else goes to `playwright test`. When one Chromium project has all the tests, only that one is
used, because three browsers prove no more than one. Name others with `--project`.

**How long it takes** is two or three runs times the length of your test, or one when there is nothing to break.

**Hunting for a test that fails once in a while?** Add `--repeat=3` or more, for example at night. The test then has to pass that often on a
healthy app, and is broken in every way in its row above. That takes four runs per test or more.

**What is kept** are the requests of the last healthy run and the replies to them, in `node_modules/.cache/playwright-dialect`, readable by you alone.
Cookies are left out, and so is whatever went to or came from a sign-in. Delete the folder whenever you like.

How many run at once is up to your `playwright.config`. Tests that share an account or a record have to run one by
one, so the kit never raises that number itself. Where each test has its own data, as is often so in CI, add `--workers=4`. To
divide the work over CI jobs, give each its own `--contract` or `--scenario`; `--shard` does not work here.

What it cannot show:

- **Saves the page does not send.** One made over a WebSocket or with Playwright's `request` fixture
  cannot be broken. The test is judged by whatever the page does send.
- **That every promise has a check.** A test ends at its first red check, so the report names the later
  ones that were not seen to fail. Reading those is the verifier agent's job, or yours.
- **A check that something is absent.** It can pass before the page has loaded, and no broken save
  exposes that. First check something that has to be there for the same user, then that the other is not.
- **A "saved" message after a redirect.** The server writes it, so a lost save goes without one and
  the test goes red either way. It is accepted with a note to check the record as well.
- **An app that keeps a failed save for later.** A save is only broken by losing it, not by an error. Whatever the page does
  with an error, such as a message or a retry, needs a scenario of its own, with a mock that refuses: `(refused)`.
- **Pages the server writes.** They can be made to fail, not to show wrong contents. That also goes for a
  double save that the app refuses: it can only be shown twice in a list the page fetches.
- **What no page shows.** `(with payment)` leaves the payment out of what the page fetches later, not out of your database. If the
  app never sends it to a page, or only inside a page the server writes, the test comes out `unproven`. When payments have a
  request of their own, such as `GET /api/payments`, name that one in a scenario instead.
- **A wrong amount that no page shows.** A test is only rejected for missing one when the page showed it at the end of the test. Otherwise
  it is accepted with a note. Every figure in the payment goes wrong at once, so to pin down the amount, name it: `(with amount)`.
  Ids are left alone, and so is a whole amount that differs per run, because it looks like one. A note says so when that leaves
  nothing to get wrong: give the test a fixed price and quantity.
- **Tests that need another one to run first.** Only tests with something to break run in the second step, so such a test fails
  there with or without a broken app, and is rejected. In a serial group, breaking the first one skips the rest, which come out `unproven`.
- **Which save it was, in an app that saves by itself.** When the number of saves differs per run, all of them are broken from
  the earliest that can be the last. The report says so, and a test that stays green comes out `unproven`.
- **Some uploads.** If the page moves on before the reply can be read, the test comes out `unproven`.
- **Every browser equally.** Chromium proves the most: WebKit does not let every reply be copied, and
  Firefox is untested.

It needs Node 18.18 or newer.

## From a request to proven tests

Ask for new tests in your own words, or type `/prove-flow "guest checkout"` to be sure that this is what starts.

The verifier script can tell that a test notices a broken save. It cannot tell that nobody thought of the
declined card. So the work is split over roles that do not check themselves:

| Role                      | Does                                                                                                                        | Does not                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `flow-planner`, an agent  | reads the app and writes the contract: what has to be true, and which bug each scenario catches                             | write tests                                   |
| The main session          | writes one test per scenario, in your dialect, with the `playwright-authoring` skill                                        | judge them, or change the contract            |
| `flow-verifier`, an agent | holds the contract against what you asked for, runs `verify-flow.js`, then reads whether each promise has its own assertion | edit anything, or hear why a test should pass |
| **You**                   | review the report and the code, and commit                                                                                  |                                               |

What does not hold is labelled as a problem of the test, the app, the contract or the environment. A test is
fixed by the session, the contract by the planner, and a new verifier judges again, three rounds at most. An app bug is reported to you, and its
test stays red: nothing is skipped or softened to make it pass.

It goes through to the report without asking you to approve each step. It stops only when it cannot tell what to
test, or when the tests would save to an address that is not your machine: say whether that is a test environment.
Expect it to take several minutes. The verifier runs each test twice, on top of the runs your session needs to get it working. For a quick test without all this, say so:
"just write it, no plan and no proof".

### From a GitHub issue

The steps and the expected result in the issue become the first scenario, and the test is run against the app:

- **The bug is still there:** the test has to fail with what the issue describes. It stays red until someone fixes the
  app, and so does a CI that runs it.
- **The bug is gone:** the test passes, and the verifier breaks the app to see whether it would notice.

Paste the text if your agent cannot open the link. For a private repository it needs the `gh` command, signed in.

### The contract

One Markdown file per flow, in `playwright-flows/`, short enough to argue about:

```markdown
# Checkout

- **Who:** a returning customer with two mugs in the cart
- **Goal:** pay for them and get them

## a declined card keeps the cart

- **Do:** pay with a card the bank declines
- **See:** "Your card was declined"
- **Lasts:** after a reload both mugs are still in the cart, 24.00 in total
- **Request:** `POST /api/orders` (refused)
- **Catches:** the customer has to fill the cart again, and leaves
```

A test belongs to a scenario when its title contains the scenario's title, so your ids and tags stay as they
are. `(refused)` says what to expect of the request, which decides how it is broken. The full list is in
[templates/flow-contract.md](templates/flow-contract.md).

You can write one yourself. `--check` says what is missing from it, without running anything:

```bash
node ~/.playwright-dialect/checks/verify-flow.js --contract playwright-flows/checkout.md --check
```

With a contract the verifier is stricter. The test needs an assertion, the request has to end the way the
contract says, and if **Lasts** promises something, the test has to look again after the request: a reload,
another page or another user. A skipped test or a `test.fail()` covers nothing.

**When a page is not enough.** A page can say "paid" while the payment provider holds another amount. Where the planner sees that a page
alone cannot settle it, it adds a line to the scenario that says what else has to be checked:

```markdown
- **Backend:** the payment provider holds 24.00 for this order
```

The kit then warns that the scenario needs a backend test as well, and so does the report, until the line ends with that test:
`Checked by tests/api/payment.spec.ts`. A scenario that saves two things at once, `(with payment)`, is always asked for this line; write "none" if
the page shows all there is. It is a warning and never fails a run. The kit does not run the backend test, and
the script does not know whether it checks enough: the verifier agent reads it if it is in the same repository.

With `--team` the contracts are committed, and CI breaks the app under their tests on every pull request.
A test that no longer notices a broken save, or no longer looks again, turns that check red. One that merely
stops checking a total does not: that takes a reader.

## Layout

```
AGENTS.md                       tells any agent how to install the kit, and how the roles fit together
init.js                         one command: asks mode and language, detects the dialect,
                                wires the hook, optionally scaffolds a first test
skills/playwright-authoring/    how to write a test — SKILL.md (always loaded) + references (on demand)
skills/prove-flow/              plan, write, prove, report: what starts when you ask for new tests
agents/                         the two roles it starts: flow-planner.md and flow-verifier.md
checks/lib/tokenize.js          structural scanner: code vs strings vs comments, method scopes
checks/lib/rules.js             the invariant rules, expressed over that structure
checks/lib/baseline.js          what git remembers of a file, to tell what a change added
checks/check-specs.js           CLI over the rules
checks/detect-conventions.js    reads a project → .claude/playwright-conventions.md
checks/scaffold.js              generates a first spec + page object in the project's dialect
checks/verify-flow.js           runs a test on a healthy app, then on a broken one, to prove it can fail
checks/lib/flow-contract.js     reads a flow contract, and says what is missing from it
checks/lib/flow-rules.js        what counts as proof, and which request to break
checks/lib/flow-probe.js        the part that runs inside Playwright: watches requests, breaks one
checks/check-violations.js      asserts the known-bad fixture trips exactly its annotated rules
checks/check-scaffold.js        asserts generated code passes the invariants, in js and ts,
                                whether detected or chosen, and that the choice survives a re-run
checks/check-install.js         installs into throwaway projects and runs the hook, the CI command
                                and the copied tools as real processes
checks/check-verify.js          asserts the verifier's verdicts; end to end when given a project
checks/check-drift.js           asserts docs, rules, fixtures and scripts still agree
hooks/pre-write.js              refuses a violating write, reports one made by a shell command, and reminds the
                                agent to build no more than the tests need
adapters/test-attribute.md      choosing `id` vs `pwid`, and wiring it into playwright.config
adapters/{vue,react,angular,svelte}.md   binding the attribute per framework, and each one's traps
templates/playwright-conventions-stub.md   for repos with no tests yet
templates/flow-contract.md      an empty flow contract, with every field explained
templates/kit-ci.yml            the kit's own GitHub Actions workflow — see "CI for the kit itself" below
examples/clean/                 known-good example (JavaScript), page object as a fixture — the checker must pass it
examples/violations/            known-bad fixture (TypeScript) — must fail on every annotated rule
examples/flow/                  a small app, its contract and its tests, each titled with the verdict it must get
```

The skill's references cover locators, page-object method design, language (JS/TS equivalents),
auth, test data, and tagging. Each is loaded only when the task needs it; `SKILL.md` stays under
100 lines because it is in context every session.

## Checks

```bash
npm test              # drift, both fixtures, scaffold output, detection, installation, verdicts
npm run check         # check-specs.js over the current directory
npm run detect        # detect-conventions.js over the current directory
```

`examples/violations/` annotates every offending line with the rule it must trip, and
`check-violations.js` asserts the match in both directions — a rule that stops firing _and_ a
rule that starts over-firing both fail. It also fails if any rule has no fixture line at all.

`check-verify.js` asserts the verifier's decisions without a browser. Give it a project that has
Playwright and it also runs `examples/flow/` for real, which takes about fifteen seconds:
`node checks/check-verify.js ~/work/your-app`. Do that after a Playwright upgrade, because the
verifier leans on how Playwright starts its workers.

No workflow runs in this repo yet. `templates/kit-ci.yml` holds one, see below.

`check-drift.js` catches the mistakes that make a rulebook rot quietly: a reference file no
longer linked from `SKILL.md`, a rule emitted but missing from the registry, an invariant count
that disagrees between `SKILL.md` and this README, an adapter nobody lists, an agent nobody starts, a
tool that `--team` forgets to copy, a script or option a doc points at that no longer exists. It caught
six of those while this README was being written.

## CI for the kit itself (optional)

```bash
mkdir -p .github/workflows && cp templates/kit-ci.yml .github/workflows/ci.yml
```

That runs the same checks `npm test` runs, across Node 18/20/22/24, on every push and pull request.

## Contributing

An **invariant** learned on a real project comes back here first, then goes out everywhere.
Dialect never does — that is the whole split, and it applies to contributions too.

Run `npm test` before opening a PR. A new rule needs four things or CI will say so: the rule in
`checks/lib/rules.js`, its id in `RULE_IDS`, an annotated line in `examples/violations/`, and the
count in the badge at the top.
Keep `SKILL.md` short — it loads into every session, so prose there is a recurring cost, and
anything the detector can answer does not belong in it.

## Support the project

The kit is free and stays free. If it saved you time, you can
[pay what you want, once](https://ranaawaismanzoor.gumroad.com/l/playwright-dialect).

---

Built by **Rana Awais Manzoor** — [github.com/awais-manzoor110](https://github.com/awais-manzoor110). Released under the [MIT License](LICENSE).
