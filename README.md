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
![rules](https://img.shields.io/badge/rules-12%20enforced-1f6feb)
![works with](https://img.shields.io/badge/works%20with-Claude%20Code-8957e5)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

A Playwright authoring kit for AI coding agents that **reads your project's conventions instead
of imposing its own**. Point it at a repo and the agent writes tests that look like the tests
already there — same language, same naming, same fixtures, same hooks, same locator attribute.

Local by default: nothing enters the repo you point it at.

</div>

## Install

Node 18+ and the target project's own Playwright. That is the whole prerequisite list — the kit
has zero dependencies, so there is no `npm install`, and CI asserts that none creep in. No other
agent skill, no MCP server, no Python.

Three commands, and the middle one is yours — copy them one at a time rather than as a block,
because `cd` is the step nobody shares.

**1. Clone the kit, outside the project it will serve.** Anywhere will do; `~/dev` is habit, not
a requirement. Keep the path — step 3 needs it.

```bash
git clone https://github.com/awais-manzoor110/playwright-dialect.git ~/dev/playwright-dialect
```

**2. Go to the project you want tests in.** Your path, not this one.

```bash
cd ~/work/your-app
```

**3. Point the kit at it.** The `.` is the project you are standing in; the long path is wherever
step 1 put the kit.

```bash
node ~/dev/playwright-dialect/init.js .
```

<details>
<summary><b>Windows PowerShell</b> — same three steps, with the paths written out</summary>

PowerShell does not expand `~` in arguments to `git` or `node`, so a literal `~` directory
appears inside whatever you were `cd`'d into. Use `$HOME` or a full path:

```powershell
git clone https://github.com/awais-manzoor110/playwright-dialect.git $HOME\dev\playwright-dialect
```

```powershell
cd C:\work\your-app
```

```powershell
node $HOME\dev\playwright-dialect\init.js .
```

</details>

It asks two questions — [which mode](#two-modes), and [which language](#the-language-question)
new tests should be written in — then reads your suite and writes
`.claude/playwright-conventions.md`. Both default to the safe answer, so pressing Enter twice is
a valid run. Piped or on CI it asks nothing: local mode, and whatever language your tests
already use.

Then ask your agent for a test. That's the whole workflow.

Re-running is safe. Every step is idempotent, and switching modes undoes the other one's ignore,
so `init.js . --team` after a local run converts cleanly.

### Options

| Flag | Effect |
|---|---|
| `--local` / `--team` | answer the mode question without the prompt |
| `--ts` / `--js` | answer the language question without the prompt (`--language ts\|js` is the same) |
| `--language auto` | drop a previous language pin and go back to matching the suite |
| `--yes` | take every default and ask nothing |
| `--hook` | **recommended** — wire the pre-write hook in local mode; team mode always wires it |
| `--scaffold <Feature>` | also generate a first spec and page object, in your dialect |
| `--no-link` | local mode: skip the `~/.claude/skills` link |
| `--gitignore` | local mode: ignore via `.gitignore` instead of `.git/info/exclude` |

### Day to day

```bash
node ~/dev/playwright-dialect/checks/check-specs.js tests/        # check what the agent wrote
node ~/dev/playwright-dialect/checks/detect-conventions.js .      # re-read the suite after it changes
```

Neither is required if you wired the hook or took team mode, which run the checks for you.

## Why

Give an agent no rules and it writes brittle tests — XPath, hard waits, positional selectors.
That much is well understood, and a rulebook fixes it.

The less obvious failure is the opposite one. Write the rulebook against a *specific* codebase
and you encode that codebase's accidents as if they were principles — a suffix on every
page-object method, a cleanup call in every `beforeEach`, one team's test-id format, a single
permitted locator attribute. Each of those is a fact about one repo, not a rule about testing.
Carried into a second repo they are just noise the agent produces with total confidence.

So the rules are split in two, and only one half is shipped:

|  | Examples | Where it comes from |
|---|---|---|
| **Invariants** | no XPath, no hard waits, no positional keys, locators don't escape the page object, no committed credentials | This kit. Enforced mechanically. |
| **Dialect** | JS or TS, spec file naming (`.spec.`, `.e2e.`, whatever your `testMatch` says), method naming, required hooks, fixture names, tags, test-id format, `id` vs `pwid`, auth strategy, data strategy, file layout | **Your repo.** Detected, never assumed. |

A kit that can't tell these apart has to guess, and it guesses in the direction of whoever wrote
it last.

## How it works

`init.js` reads your `playwright.config.*` and your existing tests, then writes
`.claude/playwright-conventions.md`. The top of that file is the part the agent acts on:

```
| Question                        | Answer                                                    |
| Language                        | TypeScript (.ts)                                          |
| New spec goes in                | tests, named *.spec.ts                                    |
| New page object goes in         | pages, class named <Thing>Page                            |
| Locator attribute               | data-testid (from config)                                 |
| Method-name suffix              | none — do not invent one                                  |
| Spec imports test from          | ../fixtures/base-test                                     |
| Tag a new test                  | @smoke, in the test title                                 |
| Hooks a new spec must carry     | beforeEach: loginPage.signIn()                            |
```

Which files it reads as tests comes from your config: the default `.spec.` / `.test.` naming
plus whatever `testMatch` declares, so a suite named `*.e2e.ts` is read as a suite rather than as
an empty one. Two patterns are declined on purpose, and the report says when: a setup project's
(`auth.setup.ts` drives the page directly by design, and spec rules would flag it), and one that
narrows tests down by extension alone (`**/*.ts` matches `fixtures.ts` just as readily).

Every row is derived from counted evidence, and the rest of the file shows the counts so you can
see how much it had to go on. Frequency is the point: a hook in 2/2 specs is reported as
*project-wide — include it*, one in 3/40 as *occasional — do NOT add by default*. That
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
node ~/dev/playwright-dialect/checks/scaffold.js . Orders          # print
node ~/dev/playwright-dialect/checks/scaffold.js . Orders --write   # create
```

The same command produces TypeScript with `[pwid="…"]` selectors, a `P` method suffix
(`submitOrderP`), your fixture barrel and your `beforeEach` in one project — and plain
JavaScript with `#id` selectors, no suffix and direct page-object construction in another. CI
asserts that both outputs pass the invariant checks.

Suffixes are read in two shapes: a trailing `_segment` (`submitOrder_ui`) and a lone trailing
capital (`submitOrderP`). A trailing camelCase *word* is deliberately not one, because nearly
every method name ends in a noun — `clickSaveButton` and `clickCancelButton` would otherwise
report `Button` as a house convention at full confidence.

## The language question

`init.js` proposes whatever your existing specs are written in, so the usual answer is Enter:

```
Which language should NEW tests be written in?

  1) TypeScript
  2) JavaScript

  Detected: this project's 34 existing spec file(s) are TypeScript.

Choose [1/2] (default 1 — TypeScript):
```

`--ts` / `--js` (or `--language ts|js`) answer it without the prompt; non-interactive runs take
the detected language; `--language auto` drops any earlier pin and goes back to matching the
suite.

The answer is **pinned** into `.claude/playwright-conventions.md` as a one-line marker, and every
later run — regenerating the dialect file, scaffolding a feature — honours it without the flag
being repeated. That matters for the case where the choice disagrees with the evidence: a suite
migrating to TypeScript has zero `.ts` specs on day one, so detection alone would drag every new
file back to JavaScript. Pinning is also why the choice is visible and editable rather than
buried in a config:

```
<!-- playwright-dialect:language=ts — edit this line, or re-run with --language auto to go back to matching the suite -->
```

Nothing else about the dialect changes: the pinned language decides `.ts` vs `.js`, type
annotations vs JSDoc, and `private` vs `#private` members, while directories, naming, fixtures,
hooks and the locator attribute keep coming from your repo.

## Two modes

`init.js` asks which one you want (local is the default, and the one it picks when it isn't
running on a terminal). `--local` / `--team` skip the question.

### local — nothing enters the repo

For your own use. The skill is linked into your `~/.claude/skills`, the dialect file is generated
and excluded *locally*, and the optional pre-write hook lives in `.claude/settings.local.json`.

```
.claude/playwright-conventions.md   ← generated, listed in .git/info/exclude
.claude/settings.local.json         ← only with --hook, also excluded
```

`.git/info/exclude` rather than `.gitignore` on purpose: the ignore rule lives in your clone's own
git directory, so it is local, and *the rule itself needs no commit*. Nothing to review, nothing
to push, no diff noise for teammates who don't use this. `git status` stays clean.

### team — the framework becomes part of the project

For sharing. Everything is copied in and meant to be committed, so a teammate clones the repo and
has the whole thing — no kit clone, no symlink, nothing to install:

```
.claude/skills/playwright-authoring/     ← the skill; Claude Code loads project skills automatically
.claude/playwright-conventions.md        ← committed, so everyone's agent reads the same dialect
.claude/settings.json                    ← pre-write hook, pointed at the vendored copy
.playwright-dialect/                     ← the checker, vendored: 7 files, no dependencies
.github/workflows/e2e-authoring-rules.yml ← runs the vendored checker on pull requests
```

The checker is **vendored rather than referenced** because that is the only way project CI can
work while the kit itself stays an unpublished local clone — a runner has no `~/dev/playwright-dialect`.
The vendored copy carries its own `{"type": "module"}`, so it runs whether or not the host project
is ESM. Re-run `init.js <project> --team` to refresh it after a kit change.

Switching modes is safe in both directions: team mode removes the local-only ignore, because in
team mode those files are the shared artefact.

## The invariants

1. **Locate by a unique, stable test attribute only.** No text, class, role, position or XPath.
   Missing attribute? Add one to the component — that is step one, not a fallback. `id` by
   default; `pwid` where `id` is generated, taken, or load-bearing for accessibility. Adding
   that attribute is the *only* change permitted to app source — see below.
2. **Repeated elements are keyed on the item's own data, never its position.** An attribute is a
   contract every test shares, so a positional one forces position on tests that wanted the key.
   A test genuinely *about* order keeps position in the query — `.nth()` over the static
   attribute prefix, inside the page object.
3. **A spec contains only imports, test structure, and page-object calls.** No `page.*`, no
   `expect(`, and no Locator reaching the spec by any route.
4. **Page-object methods are reusable and exactly one of** action / query / assertion. No boolean
   flags, no near-duplicates. Sharing a selector *internally* is encouraged — `#row(id)` called
   from five public methods beats the same string written five times.
5. **No hard waits.** Web-first assertions, and conditional retry for controls that toggle.
6. **Explore before writing.** Read the component or the DOM. A locator you guessed that happens
   to pass is worse than one that's missing.

Credentials are covered too, and not as a style rule: a literal password, token or key in a test
file is an error, because a committed secret outlives the test.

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

1. **Before the write.** `hooks/pre-write.js` is a Claude Code `PreToolUse` hook. It reconstructs
   the content the pending `Write`/`Edit` would produce, runs the invariants over it, and exits 2
   with the specific violations if any — so the agent fixes them before anything reaches disk.
   Worth wiring: it is the difference between an agent that learns the rule before the file
   lands and one that has to be corrected after. It costs one `node` process per write, analyses
   only files that read as a spec or page object, and exits 0 on any internal error, so a broken
   check can never wedge a session. In local mode `init.js --hook` wires it into
   `.claude/settings.local.json` (never committed);
   team mode wires it into the committed `.claude/settings.json` without being asked, pointed at
   the vendored copy. By hand in `~/.claude/settings.json` covers every project at once.
2. **On demand.** `node checks/check-specs.js <path>` — twelve rules, all invariant-level, none of
   them dialect. `--json` for tooling, `--quiet` for errors only.
3. **In CI** — team mode only, via the workflow above, running the vendored checker on pull
   requests. Locally, `npm test` in the kit runs the kit's own checks (drift lints, both fixtures,
   generated-code check).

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
  reads the *last* call in the returned chain.

## Layout

```
init.js                         one command: asks mode and language, detects the dialect,
                                wires the hook, optionally scaffolds a first test
skills/playwright-authoring/    the skill — SKILL.md (always loaded) + references (on demand)
checks/lib/tokenize.js          structural scanner: code vs strings vs comments, method scopes
checks/lib/rules.js             the twelve invariant rules, expressed over that structure
checks/check-specs.js           CLI over the rules
checks/detect-conventions.js    reads a project → .claude/playwright-conventions.md
checks/scaffold.js              generates a first spec + page object in the project's dialect
checks/check-violations.js      asserts the known-bad fixture trips exactly its annotated rules
checks/check-scaffold.js        asserts generated code passes the invariants, in js and ts,
                                whether detected or chosen, and that the choice survives a re-run
checks/check-drift.js           asserts docs, rules, fixtures and scripts still agree
hooks/pre-write.js              PreToolUse hook: refuses a violating write before it lands
adapters/test-attribute.md      choosing `id` vs `pwid`, and wiring it into playwright.config
adapters/{vue,react,angular,svelte}.md   binding the attribute per framework, and each one's traps
templates/playwright-conventions-stub.md   for repos with no tests yet
templates/kit-ci.yml            the kit's own GitHub Actions workflow — see "Publishing" below
examples/clean/                 known-good fixture (JavaScript) — the checker must pass it
examples/violations/            known-bad fixture (TypeScript) — must fail on every annotated rule
```

The skill's references cover locators, page-object method design, language (JS/TS equivalents),
auth, test data, and tagging. Each is loaded only when the task needs it; `SKILL.md` stays under
100 lines because it is in context every session.

## Checks

```bash
npm test              # drift + clean fixture + violations fixture + scaffold output
npm run check         # check-specs.js over the current directory
npm run detect        # detect-conventions.js over the current directory
```

`examples/violations/` annotates every offending line with the rule it must trip, and
`check-violations.js` asserts the match in both directions — a rule that stops firing *and* a
rule that starts over-firing both fail. It also fails if any rule has no fixture line at all.

There is no `.github/` directory in this repo, because the kit is local-first and a workflow
would never run. `templates/kit-ci.yml` holds it for whoever wants it — see below.

`check-drift.js` catches the mistakes that make a rulebook rot quietly: a reference file no
longer linked from `SKILL.md`, a rule emitted but missing from the registry, an invariant count
that disagrees between `SKILL.md` and this README, an adapter nobody lists, a script a doc points
at that no longer exists. It caught four of those while this README was being written.

## Publishing the kit (optional)

The kit is designed to live as a local clone. If you do want to push it so others can use it:

```bash
mkdir -p .github/workflows && cp templates/kit-ci.yml .github/workflows/ci.yml
```

That runs the same checks `npm test` runs, across Node 18/20/22/24, on every push and pull
request. Nothing else about the kit changes — team mode already works without publishing, because
it vendors.

## Contributing

An **invariant** learned on a real project comes back here first, then goes out everywhere.
Dialect never does — that is the whole split, and it applies to contributions too.

Run `npm test` before opening a PR. A new rule needs three things or CI will say so: the rule in
`checks/lib/rules.js`, its id in `RULE_IDS`, and an annotated line in `examples/violations/`.
Keep `SKILL.md` short — it loads into every session, so prose there is a recurring cost, and
anything the detector can answer does not belong in it.

---

Built by **Awais Manzoor** — [github.com/awais-manzoor110](https://github.com/awais-manzoor110). Released under the [MIT License](LICENSE).
