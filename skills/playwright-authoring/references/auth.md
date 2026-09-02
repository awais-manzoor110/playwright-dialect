# Authentication

How a test becomes signed in is almost entirely dialect — the project has already chosen, and
the dialect file's **Auth** row reports it. Read that first. What follows is how to read it, and
the handful of things that are wrong in any project.

## Reading the project's choice

| Dialect row says | What it means for your new test |
|---|---|
| Setup project (`dependencies`) — yes | Auth already ran once, before the suite. Your spec does nothing; it starts signed in. |
| `storageState` in config | Same: the browser context loads a saved session. Don't sign in again. |
| A fixture like `authenticatedPage` / `loginAs` | Use it. `test.use({ ... })` or destructure it — copy the sibling spec's form exactly. |
| API login | The suite signs in over HTTP and saves the session. Reuse that helper; never re-implement it in a page object. |
| UI login through the form | The suite drives the login form. Slow but sometimes the only option — reuse the existing page object, don't write a second one. |
| Roles listed (`admin`, `viewer`, …) | There is a per-role session. Pick the least-privileged role the test actually needs. |

If none of those appear, the project has no auth story yet. Say so before inventing one, and
propose the cheapest thing that works: one setup project writing one `storageState` file.

## True in every project

- **Credentials come from the environment.** `process.env`, a secret store, or a helper that
  reads one. Never a literal in a spec, a page object, or a committed data file — the checker
  reports `no-hardcoded-credential` as an error, and a leaked secret outlives the test.
- **Never a real person's account.** No production account, no customer's record, no real
  personal data in a fixture. Use a seeded test account.
- **Sign in as few times as possible.** A UI login in `beforeEach` across 200 tests is minutes
  of wall clock and a whole class of flake. Save the session once, reuse it.
- **A test that mutates its account's own state must not share that account** with tests running
  in parallel. Either give it a dedicated account, or make it worker-scoped, or make the mutation
  something it also undoes.
- **Never assert on the login flow from a feature test.** Login has its own test; everything else
  starts signed in.
- **Don't reload to fix a stuck session** — that hides a real bug and re-hides it every run.
