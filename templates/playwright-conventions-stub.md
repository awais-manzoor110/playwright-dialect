<!--
Fallback only. The normal path is to GENERATE this file:

    node <kit>/checks/detect-conventions.js <project-root>
    # writes <project-root>/.claude/playwright-conventions.md

Copy this stub instead only when the project has no tests yet, so there is nothing to detect.
Fill in what you've decided, delete the rest, and regenerate over it once real tests exist —
the generator preserves everything below "END GENERATED".

Keep it a lookup table, not a tutorial. The skill supplies the reasoning; this file supplies
only the facts that differ between projects.
-->

# Playwright conventions — <PROJECT NAME> (hand-written, no tests to detect yet)

<!-- BEGIN GENERATED -->
<!-- playwright-dialect:language=ts — delete this line for JavaScript, or set it to js.
     With no tests to read, this marker IS the language decision; regenerating keeps it. -->

## Files

| Fact | Decision |
|---|---|
| Spec extension / infix | `.spec.ts` / `.spec.js` / `.test.ts` |
| Spec directory | `<path>` |
| Page-object directory | `<path>` |
| Page-object class suffix | `Page` / `Section` / none |
| Test title id format | `<e.g. ORD-##, or none>` |
| Tags in test titles | `<e.g. @smoke @regression, or none>` |

## Test entry point & fixtures

| Fact | Decision |
|---|---|
| Specs import `test` from | `<@playwright/test, or the project's fixture barrel>` |
| Page objects reach a spec | `<as fixtures, registered in <file>; or built in the spec>` |
| Fixtures available to a test | `<names>` |
| How a spec gets an authenticated page | `<fixture or test.use({...}) usage>` |
| How a spec deep-links to a record | `<fixture name + usage>` |
| Hooks every spec must carry | `<none is the correct answer unless proven otherwise>` |

## Page-object dialect

| Fact | Decision |
|---|---|
| Method-name suffix | `<none, or the suffix and why>` |
| Method-name prefixes | `<click/get/expect, or the project's set>` |
| Structure | `<flat, or sections that hold the screen they belong to>` |
| Shared helpers | `<visibility assertion, timeout constant, screenshot helper — name + import path>` |

## Locators

| Fact | Decision |
|---|---|
| Locate elements by | `<role and label, or the test attribute below>` |
| Test attribute | `id` / `pwid` / `data-testid` — one only, never two. See `<kit>/adapters/test-attribute.md` |
| `testIdAttribute` set in playwright.config | `<yes → getByTestId() resolves it, or no>` |
| Repeated-element key | `<the data field rows are keyed on>` |

<!-- END GENERATED -->

## Hand-written facts (not detectable)

- Run one test: `<command>`
- Run the suite: `<command>`
- Required build step before tests: `<command or none>`
- Where test accounts / credentials come from: `<path or secret store — never inline them here>`
- Project gotchas (timeout floors, forbidden patterns, shared-state reset rules):
  -
