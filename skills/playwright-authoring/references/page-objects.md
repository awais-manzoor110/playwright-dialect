# Page-object method design

Read with SKILL.md invariant 4. Method *names* follow the project's dialect (prefix scheme,
any suffix) — the shapes below are what stays constant.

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
async expectRowVisibility(state, orderId) { await expectVisibilityState(this.#row(orderId), state); }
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
/** @param {"Visible" | "Hidden"} state */
async expectDetailPanelVisibility(state) {
  await expectVisibilityState(this.page.locator("#detail-panel"), state);
}
```

Where the project already has a shared visibility helper (the dialect file lists it), use it —
one place owns the default timeout and failure-message shape. Where it doesn't, a local
`switch` on `toBeVisible()` / `toBeHidden()` is the whole helper; don't build more.

## The conditional-retry pattern (toggles only)

Some controls toggle a boolean even when the page object exposes them directionally. A bare
click-then-assert is flaky: a click swallowed mid-transition, blindly re-sent, flips the state
back to wrong. Make the retry conditional on current state, and assert inside the same block:

```js
/** @param {"Open" | "Close"} action @param {string} itemKey */
async clickDetailButton(action, itemKey) {
  const panel = this.page.locator(`#detail-panel-${itemKey}`);
  const shouldBeOpen = action === "Open";
  if (!["Open", "Close"].includes(action)) throw new Error(`Invalid action: ${action}. Use "Open" or "Close".`);
  await expect(async () => {
    if ((await panel.isVisible()) !== shouldBeOpen) {
      await this.page.locator(`#detail-${shouldBeOpen ? "open" : "close"}-${itemKey}`).click();
    }
    await expectVisibilityState(panel, shouldBeOpen ? "Visible" : "Hidden", 3_000);
  }).toPass({ timeout: TIMEOUT_MS });
}
```

Reserve it for genuine toggles. A control with a dedicated one-directional handler needs plain
click-then-assert — the `isVisible()` guard is cost, not safety, there.

## Composition (when the project splits sections)

If the dialect file reports a `parent` back-reference, model each meaningfully separate area of
a screen as its own class holding `parent` (the top-level page object) so cross-cutting
concerns — navigation, "wait for save to settle" — are defined once on the parent instead of
copy-pasted per section:

```js
class OrdersSection {
  constructor(parent) {
    this.parent = parent;
    this.page = parent.page;
  }
  async clickRow(orderId) {
    await this.page.locator(`#orders-list-row-${orderId}`).click();
    await this.parent.waitForSaveToSettle(); // shared concern, defined once
  }
}
```

The screen object exposes each section as a named property, so a spec reads
`<page>.<section>.<method>`. If the project's page objects are flat, keep them flat.

## Anti-patterns to reject in review

- **Single-caller method** serving exactly one spec with no foreseeable reuse — generalise it
  with a parameter instead.
- **Boolean flag parameter** (`openModal(true)`) — named-state union.
- **Public locator-returning method** (`getSaveButton()`) — reachable from a spec, which then
  calls `.click()` itself and breaks invariant 3 through one layer of indirection. Make it
  internal if other methods need it; never expose it.
- **Mega page object.** One file per section. Past a few hundred lines it is probably two.
- **Hard wait** inserted to "stabilise" a flake — find the real signal to assert on.
