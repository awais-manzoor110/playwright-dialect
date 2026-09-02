---
name: playwright-authoring
description: Use whenever writing, extending, or fixing a Playwright end-to-end test in any project — locating elements, adding test attributes, writing page-object methods, or writing spec files. Triggers on "write a test", "add a playwright test", "playwright spec", "page object", "e2e test".
---

# Playwright authoring

Two layers. **Invariants** below are non-negotiable in every project. **Dialect** — names,
suffixes, hooks, fixtures, tags, file layout, locator attribute — belongs to the project and
is *read*, never assumed.

`<kit>` below is this kit's root — only `skills/playwright-authoring` is symlinked into
`~/.claude/skills/`, so `checks/` and `adapters/` sit two levels above this file. Resolve it
once per session: `dirname "$(dirname "$(dirname "$(readlink -f ~/.claude/skills/playwright-authoring/SKILL.md)")")"`.

## Step 0 — load the dialect (do this before writing a line)

In this order, stopping at the first that exists:

1. `.claude/playwright-conventions.md` in the repo. Read it. It is a terse facts table.
2. No such file, but the repo has tests → generate it:
   `node <kit>/checks/detect-conventions.js .` then read it. Takes a second, saves guessing.
3. Tests exist but you only need one answer → read the **nearest sibling spec** (same
   directory, most recently modified) and the page object it calls. That file is the template:
   mirror its imports, hook layout, naming, tag and id style exactly.
4. Greenfield, no tests at all → generate the first pair in the language and layout the project
   implies: `node <kit>/checks/scaffold.js . <FeatureName>` (add `--write` to create the files).
   Then tell the user which conventions it had to invent, so they can accept or change them.

## Invariants

1. **Locate by a unique, stable test attribute only.** Never by text, CSS class, position, or
   XPath. Which attribute (`id`, `data-testid`, `pwid`, …) is dialect — take it from Step 0. If
   the element has no such attribute, **add one to the component now** — that is step one, not
   a fallback. It is a non-behavioural test affordance and the one sanctioned reason a test
   change touches app source. Where `id` is taken, generated, or owned by a component library,
   the kit's fallback attribute is `pwid` — see `<kit>/adapters/test-attribute.md`.

   **That attribute is the ONLY edit you may make to app source.** Adding `id`/`pwid` to an
   existing element is allowed. Everything else is not: never change markup structure, props,
   state, conditionals, event handlers, styling, copy, routing, or any logic — not to make an
   element reachable, not to make a test simpler, not to "fix" a bug you noticed. If an element
   cannot be located without changing behaviour, **stop and tell the user what is in the way**
   rather than working around it. Writing a test must never alter what the app does.
2. **Repeated elements are keyed on the item's own data, never its position.** `row-${index}`
   renames itself when the list sorts or filters, so the test starts asserting on the wrong
   element while still passing — and because the attribute is a contract shared by every test,
   a positional one forces position on tests that wanted the data key. Use the identity the
   data already has (`item.id`, `row.key`).
   A test that is genuinely *about* order is not an exception: keep position in the **query**,
   not the attribute — `.nth(n)` over the static id prefix, inside the page object
   (`locator('#list [id^="list-row-"]').nth(n)`). Items with no identity at all are the only
   real exception — mark it `// index ok: <reason>`.
3. **A spec contains only imports, test structure, and page-object calls.** Zero `page.*`,
   zero `expect(...)`. Assertions are page-object methods too. A UI refactor is then a
   one-file fix, not an N-file grep.
4. **Page-object methods are reusable and exactly one of three kinds** — action (does, returns
   nothing) / query (reads, returns a value) / assertion (asserts, throws). No bare boolean
   parameter (use a named-state union: `"Open" | "Close"`), no near-duplicate of an existing
   method — extend its parameters instead. Search the page object before adding to it.
   **Locators must not escape to the spec** — but sharing one internally is good: put a
   repeated selector in an internal helper (`#row(id)`, `_row(id)`, `private`, `@private`) and
   call it from the public methods, rather than repeating the string in five places.
5. **No hard waits.** No `waitForTimeout`, no `sleep`. Use web-first assertions
   (`expect(locator).toBeVisible()`), and for a control that *toggles* rather than sets state,
   the conditional-retry pattern in `references/page-objects.md`.
6. **Explore before you write.** Read the component source or the rendered DOM for the
   attribute you are about to target. Never invent an attribute value and hope; a passing
   locator you guessed is worse than a missing one.

## Never assume — always take from the dialect

Method-name suffix or prefix scheme · whether specs carry a hook (reset/login/seed) and which ·
fixture names and how a spec gets an authenticated or deep-linked page · test-title id format
and tags · spec/page-object directories and filename pattern · `.js` vs `.ts` · locator
attribute · shared helper names (visibility assertion, screenshot, timeout constant) · whether
page objects are flat or split into sections with a `parent` back-reference.

If the dialect file says a hook or helper appears in only a few specs, it is **not** the
default — do not add it to a new spec unless asked.

## Write order

1. Step 0 — dialect loaded.
2. Find the element in the component source / running app.
3. Stable unique attribute present? No → add it (Invariants 1–2).
4. Existing page-object method that does this? Search; reuse or extend it before writing new.
5. New method needed → action, query, or assertion (Invariant 4), named in the project's scheme.
6. Write the spec as page-object calls only, mirroring the sibling spec's shape.
7. Run `node <kit>/checks/check-specs.js <paths>` (or the project's wired equivalent).

## References — load only when the answer isn't already above

| File | Load it when |
|---|---|
| `references/locators.md` | naming an attribute, editing a component to add one, or deciding what not to attribute |
| `references/page-objects.md` | writing or reviewing a method: the three kinds, internal locator helpers, the conditional-retry toggle, positional access, anti-patterns |
| `references/language.md` | the project is TypeScript, or you are unsure which language a new file takes |
| `references/auth.md` | the test needs to be signed in, or as a particular role |
| `references/test-data.md` | the test creates, mutates, or asserts on data — especially under `fullyParallel` |
| `references/tagging.md` | adding a tag, or the project has none and someone wants selective runs |
| `<kit>/adapters/test-attribute.md` | choosing between `id` and `pwid`, or wiring `testIdAttribute` |
| `<kit>/adapters/{vue,react,angular,svelte}.md` | the attribute isn't reaching the DOM, or a modal renders outside its parent |

Write in the project's language, never your preference — the dialect file's **Language** row
decides, and `references/language.md` has the JS/TS equivalents side by side.
