# Language: write what the project writes

The dialect file's **Language** row decides this, not preference and not a file count. Usually it
is simply what the existing specs use. It can also be *pinned* at setup to the other language,
and the row says so when it is:

    | Language | **TypeScript** (`.ts`) — **chosen at setup**, overriding the JavaScript the existing specs use |

That is the migration case, and it is the one time a mixed suite is correct: the old specs stay
put, every new file is the pinned language. Follow the row and do not re-derive it by counting
files — counting is what the row already did, and the pin is there to override the count.

Two things still deserve a word to the user. A pinned language means `testMatch` has to pick up
both extensions, which is worth checking once. And a suite that is mixed with *no* pin is a
stalled migration nobody decided about — say so rather than quietly picking the majority.

## The same page object in both

The structure is identical, line for line: the same methods in the same order, the same export, the
same fixtures. Only what TypeScript writes as syntax and JavaScript as JSDoc differs.

| Concern | JavaScript | TypeScript |
|---|---|---|
| Constructor | `constructor(page) { this.page = page; }` | `constructor(private readonly page: Page) {}` |
| Param + return types | JSDoc `@param` / `@returns` | annotations; drop the JSDoc types |
| Named-state union | `@param {"shown" \| "hidden"} state` | `state: "shown" \| "hidden"` |
| Internal helper | `#row(id)` or `_row(id)` | `private row(id): Locator` |
| Imports | `import { expect } from "@playwright/test"` | add `import type { Locator, Page }` |
| Own modules | `"../pages/ordersPage.js"`, with the extension | `"../pages/ordersPage"` |
| Fixtures | `/** @type {ReturnType<typeof base.extend<{ ordersPage: OrdersPage }>>} */` above `base.extend({ … })` | `base.extend<{ ordersPage: OrdersPage }>({ … })` |
| Export | default or named, as the suite does | the same |

TypeScript makes the invariants partly self-enforcing, which is worth using: a method typed
`Promise<void>` cannot silently start returning a `Locator`, and a `"shown" | "hidden"` parameter
rejects `true` at compile time rather than in review.

## Rules that shift slightly under TypeScript

- **Never `any`**, and never `as` to silence a real type error. `Locator`, `Page`, `Response`
  and `APIRequestContext` are all exported from `@playwright/test`.
- **`private` counts as internal** for the locator-helper rule, exactly like `#` and `_`. Prefer
  `#` when the project already uses it; prefer `private` when the project is TS-idiomatic.
- **Fixture types** belong in the project's existing fixture module — extend it, don't declare a
  second `test` export.
- **JSDoc doesn't disappear.** Keep it for *why*, drop it for types the signature already states.

In JavaScript, keep the JSDoc types: they are what gives the editor and the next agent the same
information the TS signature would, and they cost one line.
