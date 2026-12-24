# Page-object method design

Read with SKILL.md invariant 4. Method *names* follow the project's dialect (prefix scheme,
any suffix) — the shapes below are what stays constant.

## How a page object reaches the spec

The dialect file's row **Page objects reach a spec** decides. As a fixture is the usual answer, and
the one to take when there is nothing to go by: the page object is built in one place, and the spec
only names it.

```ts
// fixtures/base-test.ts — in JavaScript the same, with the type in JSDoc; see language.md
export const test = base.extend<{ ordersPage: OrdersPage }>({
  ordersPage: async ({ page }, use) => {
    await use(new OrdersPage(page));
  },
});

// tests/orders.spec.ts
import { test } from "../fixtures/base-test";
test("an order is kept", async ({ ordersPage }) => { … });
```

- **Add to the fixture file the suite has**, the way the others are registered there: one by one, or as
  a line in a table. Never start a second one next to it.
- **One fixture may hold them all**, as in `async ({ ui })` and `ui.ordersPage`. The dialect file names it; go
  through it, and do not add a fixture per page object beside it.
- **Import `test` from where the sibling specs do.** Often that is a file that re-exports the fixtures.
- **A second user or window is a fixture too**, with a page of its own that it closes afterwards. Look for
  one before you write it.
- **The suite builds them in its specs?** Then do that as well, and do not convert it along the way.

## Three kinds of method, and only three

| Kind | Does | Returns | Typical prefix |
|---|---|---|---|
| action | performs an interaction | nothing | `click`, `select`, `fill`, `toggle` |
| query | reads app state | a value | `get`, `extract`, `read` |
| assertion | asserts state, throws on mismatch | nothing | `expect`, `verify`, `assert` |

Wanting a fourth kind — a *public* method returning a `Locator`, or one that both acts and
asserts something unrelated to its own action — means it should be split, not that the taxonomy
is short. Internal locator helpers are not a fourth kind; see below.

## Sharing a selector: internal locator helpers

Repeating `` `#orders-list-row-${orderId}` `` across six methods is the duplication the rule
against locator-returning methods gets wrongly blamed for. Write it once, privately:

```js
/** @param {string} orderId */
#row(orderId) {
  return this.page.locator(`#orders-list-row-${orderId}`);
}

async clickRow(orderId) { await this.#row(orderId).click(); }
async getRowStatus(orderId) { return this.#row(orderId).locator(`#orders-list-status-${orderId}`).textContent(); }
async expectListed(orderId) { await expect(this.#row(orderId)).toBeVisible(); }
```

The invariant is that a Locator never reaches a **spec**, not that a page object may not hold
one. `#name`, `_name`, a TS `private`/`protected` modifier, or a `@private` JSDoc all mark a
helper as internal; the checker warns only on *public* locator returns, and reports an actual
leak as an error at the spec that consumed it.

## Addressing by position, when position is the point

An ordering test has to address rows by position. Do it in the query, over the static prefix
the id scheme guarantees — never by interpolating the index into the attribute itself:

```js
#allRows() {
  return this.page.locator('#orders-list [id^="orders-list-row-"]');
}

/** @param {number} position 1-based, as a reader counts rows */
async clickRowByPosition(position) {
  await this.#allRows().nth(position - 1).click();
}

/** @param {string[]} expectedNames top to bottom */
async expectRowOrder(expectedNames) {
  await expect(this.#allRows()).toHaveText(expectedNames);
}
```

One page object can then serve both kinds of test: keyed access for the tests that mean "this
order", positional access for the tests that mean "the third row". An `id` containing `${index}`
can only serve the second, and silently mis-serves the first.

## Assertions are methods, not inline `expect()`

Take a small named state union, never a bare boolean, so the call site explains itself:

```js
/** @param {"shown" | "hidden"} state */
async expectDetail(state) {
  await expect(this.page.locator("#detail-panel")).toBeVisible({ visible: state === "shown" });
}
```

Where the project already has a shared visibility helper (the dialect file lists it), use it —
one place owns the default timeout and failure-message shape. Where it doesn't, the line above is
all it takes; don't build a helper for it.

Use `expect.soft()` inside the method for independent facts about one state, such as the fields of a
summary: one run reports every wrong one, and the test still fails. Keep plain `expect()` where the
next step depends on the result.

## The conditional-retry pattern (toggles only)

Some controls toggle a boolean even when the page object exposes them directionally. A bare
click-then-assert is flaky: a click swallowed mid-transition, blindly re-sent, flips the state
back to wrong. Make the retry conditional on current state, and assert inside the same block:

```js
/** @param {string} itemKey @param {"shown" | "hidden"} state */
async switchDetail(itemKey, state) {
  const panel = this.page.locator(`#detail-panel-${itemKey}`);
  const visible = state === "shown";
  await expect(async () => {
    if ((await panel.isVisible()) !== visible) await this.page.locator(`#detail-toggle-${itemKey}`).click();
    await expect(panel).toBeVisible({ visible, timeout: 3_000 });
  }).toPass({ timeout: 10_000 });
}
```

Reserve it for genuine toggles. A control with a dedicated one-directional handler needs plain
click-then-assert — the `isVisible()` guard is cost, not safety, there.

## Composition (when the project splits sections)

If the dialect file reports sections that hold their screen, model each meaningfully separate area as
its own class with a reference to the top-level page object. What every area shares, such as navigation
or knowing that a save went through, is then defined once on the screen instead of copied per section:

```js
class OrdersSection {
  constructor(screen) {
    this.screen = screen;
    this.page = screen.page;
  }
  async rename(orderId, name) {
    await this.page.locator(`#orders-list-name-${orderId}`).fill(name);
    await this.screen.expectSaved(); // shared concern, defined once
  }
}
```

The screen object exposes each section as a named property, so a spec reads
`<page>.<section>.<method>`. If the project's page objects are flat, keep them flat.

## Anti-patterns to reject in review

- **Single-caller method** serving exactly one spec with no foreseeable reuse — generalise it
  with a parameter instead.
- **Boolean flag parameter** (`showBasket(true)`) — named-state union.
- **Public locator-returning method** (`getBasketButton()`) — reachable from a spec, which then
  calls `.click()` itself and breaks invariant 3 through one layer of indirection. Make it
  internal if other methods need it; never expose it.
- **Mega page object.** One file per section. Past a few hundred lines it is probably two.
- **Hard wait** inserted to "stabilise" a flake — find the real signal to assert on.
