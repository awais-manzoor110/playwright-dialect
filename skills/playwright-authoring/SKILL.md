---
name: playwright-authoring
description: The house style for Playwright tests in any project. Use whenever extending, changing or fixing a Playwright or e2e test, a page object, a locator or a test attribute, and for the writing step of prove-flow. Asked for new tests? Start with the prove-flow skill, which has them planned and proven and comes back here to write them.
---

# Playwright authoring

**Asked for new tests?** Start with the `prove-flow` skill: it has them planned, sends you back here to write them,
and has them proven. Stay here for changes to existing tests, or when the user wants no plan and no proof.

**Never commit, push or open a pull request on your own.** The user reviews the code first, and asks for it after that.

Two layers. **Invariants** hold in every project. **Dialect** (names, hooks, fixtures, tags, file layout, how
elements are located) belongs to the project and is *read*, never assumed.

`<kit>` below is `.playwright-dialect/` when the repo has that folder. Otherwise run
`readlink -f ~/.claude/skills/playwright-authoring` and take the folder two levels above the answer.

## Step 0 — load the dialect before writing a line, from the first of these that exists

1. `.claude/playwright-conventions.md`, next to `playwright.config`. Read it. It is a terse facts table.
2. No such file, but the repo has tests → `node <kit>/checks/detect-conventions.js .`, then read it.
3. Only need one answer → the **nearest sibling spec** (same directory, most recent) and its page object are the
   template: mirror imports, hook layout, naming, tag and id style exactly.
4. No tests at all → `node <kit>/checks/scaffold.js . <FeatureName> --write`. Tell the user what it had to invent.

## Invariants

1. **Locate by something unique and stable, the way the suite already does.** Step 0 says which: a
   test attribute (`id`, `data-testid`, `pwid`, …) or role and label. Never a CSS class, a
   position or XPath, and never act on an element by its text. If the suite's way cannot single
   the element out, **add an attribute to the component now** — that is step one, not a fallback.
   Where `id` is taken, generated, or owned by a component library, use `pwid` — see
   `<kit>/adapters/test-attribute.md`.

   **That attribute is the ONLY edit you may make to app source.** Never change markup structure,
   props, state, conditionals, event handlers, styling, copy, routing, or any logic — not to make
   an element reachable, not to make a test simpler, not to "fix" a bug you noticed. If an element
   cannot be located without changing behaviour, **stop and tell the user what is in the way**.
   Writing a test must never alter what the app does.
2. **Repeated elements are keyed on the item's own data, never its position.** `row-${index}`
   renames itself when the list sorts or filters, so the test starts asserting on the wrong
   element while still passing. Use the identity the data already has (`item.id`, `row.key`).
   A test genuinely *about* order keeps position in the **query**, not the attribute: `.nth(n)` over
   the static id prefix, inside the page object (`locator('#list [id^="list-row-"]').nth(n)`). The
   only exception is an item with no identity at all — mark it `// index ok: <reason>`.
3. **A spec contains only imports, test structure, and page-object calls.** Zero `page.*`, zero
   `expect(...)` — assertions are page-object methods too, so a UI refactor is a one-file fix.
   The spec passes in the value it expects: `expectTotal("42.00")`, never `expectCorrectTotal()`.
4. **Page-object methods are reusable and exactly one of three kinds** — action (does, returns
   nothing) / query (reads, returns a value) / assertion (asserts, throws). No bare boolean
   parameter (use a named-state union: `"shown" | "hidden"`), no near-duplicate of an existing
   method — extend its parameters instead. Search the page object before adding to it.
   **Locators must not escape to the spec** — but sharing one internally is good: put a repeated
   selector in an internal helper (`#row(id)`, `_row(id)`, `private`, `@private`).
5. **No hard waits.** No `waitForTimeout`, no `sleep`. Use web-first assertions
   (`expect(locator).toBeVisible()`), and for a control that *toggles* rather than sets state,
   the conditional-retry pattern in `references/page-objects.md`.
6. **Explore before you write.** Read the component source or the rendered DOM for the
   attribute you are about to target. Never invent an attribute value and hope; a passing
   locator you guessed is worse than a missing one.
7. **A test must be able to fail.** End on an awaited assertion about what the user should see,
   never inside an `if` or a `catch` that can hide it. A query such as `isVisible()` answers false
   instead of failing, so it is not an assertion. Never mock the request the test is about. If the
   test is right and the app is wrong, report the bug — never bend the test until it passes.

## Never assume — always take from the dialect

Method-name suffix or prefix scheme · whether specs carry a hook (reset/login/seed) and which ·
whether page objects arrive as fixtures or are built in the spec · how a spec gets an
authenticated or deep-linked page · test-title id format and tags · spec/page-object directories and filename pattern · `.js` vs `.ts` · locating by role
and label or by which attribute · shared helper names (visibility assertion, screenshot, timeout
constant) · whether page objects are flat or split into sections that hold their screen.

If the dialect file says a hook or helper appears in only a few specs, it is **not** the
default — do not add it to a new spec unless asked.

## No more than it takes

Stop at the first of these that holds:

1. Neither the contract nor the user asks for it → leave it out.
2. A page object, fixture or helper does it already → use that.
3. Playwright does it by itself, such as waiting and retrying → write nothing.
4. An existing method does it with one more parameter → extend that method.
5. Only then: the least code that works.

Every method you add is called by a test of today. No base class, wrapper, option or helper for later. **Never save on
what proves it:** the assertions, with their whole value, the second look after a reload, test data of its own.

## Write order

1. Step 0, then find the element in the component source / running app.
2. Can the suite's own way single it out? No → add the attribute (Invariants 1–2).
3. Existing page-object method that does this? Search; reuse or extend it before writing new.
4. New method needed → action, query, or assertion (Invariant 4), named in the project's scheme.
5. Write the spec as page-object calls only, mirroring the sibling spec's shape. Where page objects
   arrive as fixtures, register a new one in the fixture file and destructure it; no `new` in a spec.
6. Take out what no test calls. Run `node <kit>/checks/check-specs.js <paths>` (or the project's wired equivalent), then the new or changed test
   once, on this machine or a test environment, never on production. Red? Find out why: fix a mistake in the
   test, but when the app is wrong, leave the test red and report it.

## References — load only when the answer isn't already above

| File | Load it when |
|---|---|
| `references/locators.md` | naming an attribute, editing a component to add one, or deciding what not to attribute |
| `references/page-objects.md` | writing or reviewing a method: the three kinds, internal locator helpers, the conditional-retry toggle, positional access, anti-patterns |
| `references/language.md` | the project is TypeScript, or you are unsure which language a new file takes |
| `references/auth.md` | the test needs to be signed in, or as a particular role |
| `references/test-data.md` | the test creates, mutates, or asserts on data — especially under `fullyParallel` |
| `references/tagging.md` | adding a tag, or the project has none and someone wants selective runs |
| `<kit>/adapters/test-attribute.md` | choosing between `id` and `pwid`, or wiring `testIdAttribute`; the framework files next to it when the attribute isn't reaching the DOM, or a modal renders outside its parent |
