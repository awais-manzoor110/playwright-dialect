# Tagging and selection

Tags exist so a subset of the suite can be run on demand. The taxonomy is entirely the
project's, and the dialect file reports both the tags in use and the **Tag style** — which form
the project writes them in. Match it; don't introduce a second convention.

## The two forms

```js
test("L205-06 place an order @smoke", async ({ ordersPage }) => {});   // in the title
test("L205-06 place an order", { tag: ["@smoke"] }, async ({ ordersPage }) => {});   // option (Playwright 1.42+)
```

Both are selected with `--grep @smoke`. The option form keeps titles readable and is the better
default for a new suite; the title form is what most existing suites use, and consistency beats
elegance inside one suite.

## If the project has no tags yet

Propose the smallest set that answers a real question, and say that you are proposing it:

- `@smoke` — the handful of tests that prove the app is up. Runs on every commit.
- `@regression` — everything else. Runs before release.
- One tag for tests that **must not run in parallel with others** — they mutate global state
  (feature flags, locale, permissions, a shared account). Name it after what it does
  (`@serial`, `@destructive`), and run it in its own pass.

More tags than that tends to produce tags nobody selects on. Add the fourth when someone asks
for it.

## Rules

- **A tag is a selection mechanism, not a label.** If no command ever greps for it, delete it.
- **Whether one test may carry several tags is a project decision.** Some suites enforce exactly
  one so that `@smoke` and `@regression` partition the suite; others stack them. The dialect file
  shows which. Don't switch it in one PR.
- **A tag on `describe` applies to every test inside it** — convenient, and easy to forget when
  adding a test to that block later. If the project puts tags only on tests, keep doing that.
- **State-mutating tests need the isolation tag even when they look small.** A test that flips a
  feature flag is not a smoke test that happens to write; it is a test that can fail every other
  test running beside it.
- **Never tag a test to exclude it from CI** as a way of dealing with flake. That is a `skip`
  with a `FIXME` and an owner, visible in the report — not a tag that quietly drops coverage.
